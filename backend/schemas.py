from datetime import date
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class CreateProposal(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    action: Literal["create_todo"]
    title: str

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: str) -> str:
        if not value.strip() or "\x00" in value:
            raise ValueError("Enter a task title.")
        return value.strip()


class CreateTodo(CreateProposal):
    description: str | None = None
    due_date: str | None = Field(None, pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    due_time: str | None = Field(None, pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")

    @model_validator(mode="after")
    def validate_deadline(self) -> Self:
        if self.due_date:
            date.fromisoformat(self.due_date)
        elif self.due_time:
            raise ValueError("Choose a date before setting a time.")
        return self


class CreateRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    list_id: int = Field(gt=0, le=2**63 - 1)
    proposal: CreateTodo


class TaskSelection(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    action: Literal["complete_todo", "delete_todo"]
    id: int = Field(gt=0, le=2**63 - 1)


class SelectionRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    list_id: int = Field(gt=0, le=2**63 - 1)
    version: int = Field(gt=0, le=2**63 - 1)
    proposal: TaskSelection


class ConfirmationRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    token: str = Field(min_length=1)
    accept: bool


class CommandRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True)

    text: str = Field(min_length=1, max_length=500, pattern=r"^[^\x00]+$")
    list_id: int = Field(gt=0, le=2**63 - 1)
