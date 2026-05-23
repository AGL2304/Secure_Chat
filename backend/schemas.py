# schemas.py
from datetime import datetime
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class UserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=50, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(min_length=6, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str


class PublicKeyUpdate(BaseModel):
    public_key: str = Field(min_length=16, max_length=4096)


class UsernameUpdate(BaseModel):
    new_username: str = Field(min_length=3, max_length=50, pattern=r"^[a-zA-Z0-9_.-]+$")
    current_password: str = Field(min_length=1, max_length=128)


class PasswordUpdate(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=6, max_length=128)


class AvatarUpdate(BaseModel):
    # Either an emoji char (max 8 chars) or a base64 data URL (max 200KB)
    avatar: str = Field(min_length=1, max_length=262144)


class MessageIn(BaseModel):
    recipient: str = Field(min_length=3, max_length=50, pattern=r"^[a-zA-Z0-9_.-]+$")
    # Increased to 2MB to support encrypted media (images compressed + base64 + AES overhead)
    ciphertext: str = Field(min_length=1, max_length=2097152)
    nonce: str = Field(min_length=1, max_length=255)
    ephemeral_key: str = Field(min_length=1, max_length=4096)


class MessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    sender: str
    recipient: str
    ciphertext: str
    nonce: str
    ephemeral_key: Optional[str]
    status: str = "sent"
    is_deleted: int = 0
    created_at: datetime