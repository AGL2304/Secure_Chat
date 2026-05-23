# models.py
from sqlalchemy import Column, DateTime, Integer, String, Text
from sqlalchemy.sql import func

try:
    from .database import Base
except ImportError:
    from database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(50), unique=True, index=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    public_key = Column(Text, nullable=True)
    avatar = Column(Text, nullable=True)  # base64 data URL ou emoji character
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Message(Base):
    __tablename__ = "messages"

    id = Column(Integer, primary_key=True, index=True)
    sender = Column(String(50), index=True, nullable=False)
    recipient = Column(String(50), index=True, nullable=False)
    ciphertext = Column(Text, nullable=False)
    nonce = Column(String(255), nullable=False)
    ephemeral_key = Column(Text, nullable=True)
    status = Column(String(20), nullable=False, default="sent")   # sent | delivered | read
    is_deleted = Column(Integer, nullable=False, default=0)        # 0=visible 1=deleted (soft)
    created_at = Column(DateTime(timezone=True), server_default=func.now())