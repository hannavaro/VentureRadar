from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]
Outcome = Literal["passed", "review", "rejected"]
Industry = Literal["", "B2B SaaS", "AI и данные", "E-commerce", "Кибербезопасность", "Образование", "Логистика", "HR Tech", "Финтех"]
Monetization = Literal["", "Подписка", "Подписка + использование", "Лицензия", "Комиссия", "Разовая оплата"]


class ResearchQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    topic: str = Field(min_length=3, max_length=120)
    industry: Industry = ""
    market: str = Field(default="", max_length=80)
    audience: Literal["", "B2B", "B2C"] = ""
    monetization: Monetization = ""
    jurisdiction: str = Field(default="", max_length=100)
    excludeCis: Literal[True] = True
    strict: bool = False
    limit: int = Field(default=30, ge=1, le=36)
    maxBudget: int = Field(default=0, ge=0, le=1_000_000)
    minScore: int = Field(default=0, ge=0, le=100)
    mode: Literal["quick", "deep"] = "quick"
    scenario: Literal["standard"] = "standard"


class JobInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: ResearchQuery
    weights: tuple[int, int, int, int, int, int] = (30, 20, 15, 15, 10, 10)
    provider: Literal["openai", "codex-mcp"] | None = None
    model: str | None = Field(default=None, max_length=90)
    confirmExpensive: bool = False
    replayFromId: str | None = Field(default=None, pattern=r"^[a-f0-9-]{36}$")
    targetModelId: str | None = Field(default=None, pattern=r"^live-[0-9a-f]{24}$")
    criterion: int | None = Field(default=None, ge=0, le=4)
    refreshIds: list[str] = Field(default_factory=list, max_length=36)
    savedOnly: bool = False
    productSourceUrls: list[Annotated[str, StringConstraints(max_length=400)]] = Field(default_factory=list, max_length=4)
    candidateNames: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)]] = Field(default_factory=list, max_length=36)
    ownerBudget: int | None = Field(default=None, ge=0, le=1_000_000_000)
    ownerTeam: int = Field(default=1, ge=1, le=10000)


class PerformanceInput(BaseModel):
    profile: Literal["eco", "balanced", "deep"]
    drain: bool = False


class SearchTerms(BaseModel):
    terms: list[Text] = Field(min_length=2, max_length=8)


class Finding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quote_index: int = Field(ge=0, le=7)
    complexity: Literal["low", "medium", "high"]


class AnalysisNotes(BaseModel):
    model_config = ConfigDict(extra="forbid")
    demandHypothesis: Text
    buyerHypothesis: Text
    firstPaidPilot: Text
    experiment: Text
    stopCondition: Text
    missingEvidence: list[Text] = Field(min_length=1, max_length=5)


class Revision(BaseModel):
    result: Outcome
    explanation: str = Field(min_length=8, max_length=700)
    sourceIds: list[str] = Field(default_factory=list, max_length=8)
