import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
from bson import ObjectId
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from pymongo import MongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError

SECRETO = os.getenv("JWT_SECRET", "cambia-esta-frase-larga-en-produccion")
ALGORITMO = "HS256"

DOCENTE_CORREO = os.getenv("DOCENTE_CORREO", "docente@cbtis213.edu.mx").strip().lower()
DOCENTE_PASSWORD = os.getenv("DOCENTE_PASSWORD", "cbtis213")
DOCENTE_PASSWORD_HASH = os.getenv("DOCENTE_PASSWORD_HASH", "")

cliente = MongoClient(os.getenv("MONGO_URI", "mongodb://localhost:27017/"))
db = cliente["cbtis213"]

# Índice único en CURP (sparse=True por si algún registro de prueba no trae CURP)
db.alumnos.create_index("curp", unique=True, sparse=True)

app = FastAPI(title="API Portal CBTIS 213")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://jeshuarojas55-byte.github.io/jeshuarojas55-byte.githud.io"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

COLECCIONES_PERMITIDAS = {
    "alumnos",
    "docs",
    "decisiones",
    "revisiones",
    "avisos",
    "calif",
    "bitacora",
}


class Inscripcion(BaseModel):
    nombre: str = Field(..., min_length=1)
    apellidos: str = Field(..., min_length=1)
    nacimiento: Optional[str] = ""
    curp: str = Field(..., min_length=10)
    grado: str = Field(..., min_length=1)
    turno: str = Field(..., min_length=1)
    procedencia: Optional[str] = ""
    tutor: dict = Field(default_factory=dict)


class Login(BaseModel):
    id: str
    clave: str


class DocenteLogin(BaseModel):
    correo: str
    password: str


def norm_clave(texto: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (texto or "").upper())


def verificar_password_docente(password_plana: str) -> bool:
    if DOCENTE_PASSWORD_HASH:
        try:
            return bcrypt.checkpw(
                password_plana.encode("utf-8"),
                DOCENTE_PASSWORD_HASH.encode("utf-8"),
            )
        except Exception:
            return False
    return password_plana == DOCENTE_PASSWORD


def serializar_doc(doc: dict) -> dict:
    limpio = {}
    for k, v in doc.items():
        if k == "claveHash":
            continue
        if k == "_id":
            limpio["id"] = limpio.get("id") or str(v)
        elif isinstance(v, ObjectId):
            limpio[k] = str(v)
        elif isinstance(v, datetime):
            limpio[k] = v.isoformat()
        elif isinstance(v, bytes):
            limpio[k] = v.decode("utf-8", errors="ignore")
        else:
            limpio[k] = v
    return limpio


def crear_token(sub: str, rol: str, correo: Optional[str] = None) -> str:
    payload = {
        "sub": sub,
        "rol": rol,
        "correo": correo or "",
        "exp": datetime.now(timezone.utc) + timedelta(hours=2),
    }
    return jwt.encode(payload, SECRETO, algorithm=ALGORITMO)


def obtener_usuario_actual(authorization: Optional[str] = Header(default=None)) -> dict:
    if not authorization:
        raise HTTPException(status_code=401, detail="Falta cabecera Authorization")
    partes = authorization.split()
    if len(partes) != 2 or partes[0].lower() != "bearer":
        raise HTTPException(status_code=401, detail="Formato de token inválido")
    try:
        return jwt.decode(partes[1], SECRETO, algorithms=[ALGORITMO])
    except JWTError:
        raise HTTPException(status_code=401, detail="Sesión expirada o inválida")


def exigir_docente(usuario: dict = Depends(obtener_usuario_actual)) -> dict:
    if usuario.get("rol") != "docente":
        raise HTTPException(status_code=403, detail="Se requiere permiso docente")
    return usuario


@app.post("/api/alumnos", status_code=201)
def inscribir(d: Inscripcion):
    clave_plana = secrets.token_hex(4).upper()
    folio = "REG-2026-" + secrets.token_hex(3).upper()
    curp_limpia = d.curp.strip().upper()

    hash_bytes = bcrypt.hashpw(norm_clave(clave_plana).encode("utf-8"), bcrypt.gensalt())

    doc = {
        "nombre": d.nombre.strip(),
        "apellidos": d.apellidos.strip(),
        "nacimiento": (d.nacimiento or "").strip(),
        "curp": curp_limpia,
        "grado": d.grado.strip(),
        "turno": d.turno.strip(),
        "procedencia": (d.procedencia or "").strip(),
        "tutor": d.tutor,
        "folio": folio,
        "estado": "pendiente",
        "claveHash": hash_bytes,
        "creado": datetime.now(timezone.utc).isoformat(),
    }

    try:
        res = db.alumnos.insert_one(doc)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="Ya existe esa CURP")

    return {
        "id": str(res.inserted_id),
        "folio": folio,
        "clave": clave_plana,
    }


@app.post("/api/login")
def login(d: Login):
    ident = (d.id or "").strip()
    clave_limpia = norm_clave(d.clave)
    if not ident or not clave_limpia:
        raise HTTPException(status_code=400, detail="Datos incompletos")

    ident_upper = ident.upper()
    ident_lower = ident.lower()

    alumno = db.alumnos.find_one({
        "$or": [
            {"folio": ident_upper},
            {"matricula": ident_upper},
            {"tutor.correo": ident_lower},
        ]
    })

    if not alumno or not alumno.get("claveHash"):
        raise HTTPException(status_code=401, detail="Datos incorrectos")

    hash_guardado = alumno["claveHash"]
    if isinstance(hash_guardado, str):
        hash_guardado = hash_guardado.encode("utf-8")

    if not bcrypt.checkpw(clave_limpia.encode("utf-8"), hash_guardado):
        raise HTTPException(status_code=401, detail="Datos incorrectos")

    token = crear_token(
        sub=str(alumno["_id"]),
        rol="alumno",
        correo=(alumno.get("tutor") or {}).get("correo"),
    )
    return {
        "token": token,
        "alumnoId": str(alumno["_id"]),
        "folio": alumno.get("folio"),
    }


@app.post("/api/docente/login")
def login_docente(d: DocenteLogin):
    correo_limpio = (d.correo or "").strip().lower()
    password_plana = d.password or ""

    if not correo_limpio or not password_plana:
        raise HTTPException(status_code=400, detail="Datos incompletos")

    if correo_limpio != DOCENTE_CORREO or not verificar_password_docente(password_plana):
        raise HTTPException(status_code=401, detail="Correo o contraseña de docente incorrectos")

    token = crear_token(
        sub=f"docente:{correo_limpio}",
        rol="docente",
        correo=correo_limpio,
    )
    return {
        "token": token,
        "correo": correo_limpio,
        "rol": "docente",
    }


@app.get("/api/yo")
def yo(usuario: dict = Depends(obtener_usuario_actual)):
    if usuario.get("rol") != "alumno":
        raise HTTPException(status_code=403, detail="Solo disponible para sesión de alumno")
    try:
        oid = ObjectId(usuario["sub"])
    except Exception:
        raise HTTPException(status_code=400, detail="ID de usuario inválido")

    alumno = db.alumnos.find_one({"_id": oid})
    if not alumno:
        raise HTTPException(status_code=404, detail="Alumno no encontrado")
    return serializar_doc(alumno)


@app.get("/api/contador/siguiente")
def siguiente_numero(min: int = Query(default=0), _docente: dict = Depends(exigir_docente)):
    doc = db.meta.find_one_and_update(
        {"_id": "contador_matricula"},
        [
            {
                "$set": {
                    "n": {
                        "$add": [
                            {"$max": [{"$ifNull": ["$n", 0]}, min]},
                            1,
                        ]
                    }
                }
            }
        ],
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return {"n": doc["n"]}


@app.get("/api/{coleccion}")
def listar_coleccion(coleccion: str, usuario: dict = Depends(obtener_usuario_actual)):
    if coleccion not in COLECCIONES_PERMITIDAS:
        raise HTTPException(status_code=404, detail="Colección no válida")

    col = db[coleccion]
    if usuario.get("rol") == "docente":
        docs = col.find({})
    else:
        if coleccion == "alumnos":
            docs = col.find({"_id": ObjectId(usuario["sub"])})
        elif coleccion in {"docs", "calif"}:
            docs = col.find({"alumnoId": usuario["sub"]})
        elif coleccion == "decisiones":
            docs = col.find({"_id": usuario["sub"]})
        elif coleccion == "revisiones":
            docs = col.find({"alumnoId": usuario["sub"]})
        elif coleccion == "avisos":
            docs = col.find({"$or": [{"alumnoId": None}, {"alumnoId": ""}, {"alumnoId": usuario["sub"]}]})
        else:
            raise HTTPException(status_code=403, detail="Sin permiso para esta colección")

    return [serializar_doc(d) for d in docs]


@app.put("/api/{coleccion}/{doc_id}")
def reemplazar_documento(
    coleccion: str,
    doc_id: str,
    datos: dict,
    usuario: dict = Depends(obtener_usuario_actual),
):
    if coleccion not in COLECCIONES_PERMITIDAS:
        raise HTTPException(status_code=404, detail="Colección no válida")
    if usuario.get("rol") != "docente" and coleccion not in {"docs"}:
        raise HTTPException(status_code=403, detail="Sin permiso de escritura")

    payload = dict(datos)
    payload["id"] = doc_id
    if usuario.get("rol") != "docente" and coleccion == "docs":
        payload["alumnoId"] = usuario["sub"]

    db[coleccion].replace_one({"_id": doc_id}, payload, upsert=True)
    return {"ok": True, "id": doc_id}


@app.patch("/api/{coleccion}/{doc_id}")
def actualizar_documento(
    coleccion: str,
    doc_id: str,
    cambios: dict,
    _docente: dict = Depends(exigir_docente),
):
    if coleccion not in COLECCIONES_PERMITIDAS:
        raise HTTPException(status_code=404, detail="Colección no válida")

    limpio = {k: v for k, v in cambios.items() if k != "_id"}
    db[coleccion].update_one({"_id": doc_id}, {"$set": limpio}, upsert=True)
    return {"ok": True, "id": doc_id}


@app.delete("/api/{coleccion}/{doc_id}")
def eliminar_documento(
    coleccion: str,
    doc_id: str,
    _docente: dict = Depends(exigir_docente),
):
    if coleccion not in COLECCIONES_PERMITIDAS:
        raise HTTPException(status_code=404, detail="Colección no válida")

    db[coleccion].delete_one({"_id": doc_id})
    return {"ok": True, "id": doc_id}
