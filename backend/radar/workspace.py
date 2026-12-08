from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .storage import db


router = APIRouter(prefix="/v1/workspace")
Dossier = Annotated[str, Field(pattern=r"^live-[0-9a-f]{24}$")]
ScenarioKey = Annotated[str, Field(pattern=r"^live-[0-9a-f]{24}(?::(?:downside|upside))?$")]
BoundedText = Annotated[str, Field(max_length=1800)]
Weight = Annotated[int, Field(ge=0, le=100)]
Amount = Annotated[float, Field(ge=0, le=1_000_000_000, allow_inf_nan=False)]
DEFAULT_WEIGHTS = (30, 20, 15, 15, 10, 10)


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: BoundedText
    date: Annotated[str, Field(max_length=40)]


class Task(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Annotated[str, Field(min_length=1, max_length=70)]
    text: BoundedText
    done: bool


class Project(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["Избранное", "Запланирована проверка", "Проверяется спрос", "Разрабатывается MVP",
                    "Первые клиенты", "Остановлено", "Масштабирование"]
    notes: list[Event] = Field(max_length=200)
    history: list[Event] = Field(max_length=500)
    tasks: list[Task] = Field(max_length=200)
    reason: BoundedText


class FinanceInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    price: Amount
    customers: Amount
    fixed: Amount
    variable: Amount
    cac: Amount
    capital: Amount
    monthlyChurn: Annotated[float, Field(ge=0, le=100, allow_inf_nan=False)] | None = None


class WorkspaceData(BaseModel):
    model_config = ConfigDict(extra="forbid")
    favorites: list[Dossier] = Field(default_factory=list, max_length=500)
    comparison: list[Dossier] = Field(default_factory=list, max_length=4)
    projects: dict[Dossier, Project] = Field(default_factory=dict, max_length=500)
    plan: dict[Dossier, Annotated[list[BoundedText], Field(max_length=100)]] = Field(default_factory=dict, max_length=500)
    finance: dict[ScenarioKey, FinanceInputs] = Field(default_factory=dict, max_length=1500)
    weights: tuple[Weight, Weight, Weight, Weight, Weight, Weight] = DEFAULT_WEIGHTS

    @model_validator(mode="after")
    def valid_weights(self):
        if sum(self.weights) != 100:
            raise ValueError("Вес критериев оценки должен составлять 100%.")
        return self


class WorkspaceWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=0)
    data: WorkspaceData


@router.get("")
def read_workspace():
    with db() as connection:
        row = connection.execute("SELECT version,content FROM owner_workspace WHERE id=1").fetchone()
    data = WorkspaceData.model_validate(row["content"] if row else {})
    return {"version": row["version"] if row else 0, "data": data.model_dump(mode="json", exclude_none=True)}


@router.post("")
def save_workspace(body: WorkspaceWrite):
    with db() as connection:
        connection.execute("INSERT INTO owner_workspace(id) VALUES (1) ON CONFLICT DO NOTHING")
        row = connection.execute("""UPDATE owner_workspace SET content=%s,version=version+1
                                  WHERE id=1 AND version=%s RETURNING version""",
                                 (Jsonb(body.data.model_dump(mode="json")), body.version)).fetchone()
        if not row:
            raise HTTPException(409, "Рабочее пространство изменилось в другой вкладке. Обновите страницу.")
    return row
