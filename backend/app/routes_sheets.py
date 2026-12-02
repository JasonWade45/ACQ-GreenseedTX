"""The Google Sheet link: read the pipeline, review it as an import, underwrite a deal.

Everything here is local until a person presses a button. Reading returns a preview; the
import creates a normal Import Center batch that still needs approval; the only outbound
write is the optional Apps Script webhook the owner configured.
"""

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field
from sqlalchemy.orm import Session

from .config import get_settings
from .db import get_db
from .schemas import StrictModel
from .services import google_sheets as sheets
from .services.imports import upload_batch

router = APIRouter(prefix="/api")
DB = Annotated[Session, Depends(get_db)]


class ImportIn(StrictModel):
    tab: Optional[str] = Field(default=None, max_length=100)


class UnderwritingIn(StrictModel):
    address: str = Field(min_length=1, max_length=300)
    arv: float = Field(gt=0, le=100_000_000)
    repairs: float = Field(ge=0, le=10_000_000)
    asking: Optional[float] = Field(default=None, gt=0, le=100_000_000)
    assignment_fee: float = Field(default=15000, ge=0, le=1_000_000)
    mao_percent: float = Field(default=70, gt=0, le=100)
    cushion_percent: float = Field(default=9, ge=0, le=50)
    notes: Optional[str] = Field(default=None, max_length=4000)


def configured(settings) -> tuple[str, str]:
    if not settings.google_sheet_id.strip():
        raise HTTPException(
            400,
            "No pipeline sheet is configured. Set GOOGLE_SHEET_ID in the data folder's .env "
            "to the sheet link, then reload.",
        )
    try:
        return (
            sheets.sheet_id_from(settings.google_sheet_id),
            settings.google_sheet_pipeline_tab or "Sheet1",
        )
    except sheets.SheetError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/sheets/status")
def status():
    settings = get_settings()
    sheet_id = settings.google_sheet_id.strip()
    return {
        "configured": bool(sheet_id),
        "sheet_id": sheet_id,
        "pipeline_tab": settings.google_sheet_pipeline_tab,
        "analysis_tab": settings.google_sheet_analysis_tab,
        "webhook_configured": bool(settings.google_sheet_webhook_url.strip()),
        "url": (
            f"https://docs.google.com/spreadsheets/d/{sheet_id}/edit"
            if sheet_id
            else None
        ),
    }


@router.get("/sheets/pipeline")
def pipeline(
    refresh: bool = Query(False),
    tab: Optional[str] = Query(None, max_length=100),
):
    """The live pipeline as the application reads it, with a computed summary.

    The summary is calculated from the rows in front of it, so it can differ from the
    hand-typed header figures in the sheet itself. The sheet stays the source of rows.
    """
    del refresh  # Every read is live; the parameter exists so the interface can say so.
    settings = get_settings()
    sheet_id, default_tab = configured(settings)
    try:
        data = sheets.read_pipeline(sheet_id, tab or default_tab)
    except sheets.SheetError as exc:
        raise HTTPException(502, str(exc)) from exc
    data["configured"] = True
    return data


@router.post("/sheets/pipeline/import")
def import_pipeline(body: ImportIn, db: DB):
    """Turn the sheet into a normal, reviewed Import Center batch."""
    settings = get_settings()
    sheet_id, default_tab = configured(settings)
    tab = body.tab or default_tab
    try:
        data = sheets.read_pipeline(sheet_id, tab)
    except sheets.SheetError as exc:
        raise HTTPException(502, str(exc)) from exc
    if not data["leads"]:
        raise HTTPException(400, "That tab has no seller rows to import")
    content = sheets.pipeline_csv(data["headers"], data["leads"])
    batch, repeated = upload_batch(db, content, f"google-sheet-{tab}.csv", settings)
    return {
        "batch_id": batch.id,
        "rows": len(data["leads"]),
        "tab": tab,
        "repeated_file": repeated,
        "review_url": f"/imports?batch={batch.id}",
    }


@router.post("/sheets/underwriting")
def underwrite(body: UnderwritingIn):
    """The deterministic number, before anything is written anywhere."""
    result = sheets.underwriting(
        arv=body.arv,
        repairs=body.repairs,
        asking=body.asking,
        assignment_fee=body.assignment_fee,
        mao_percent=body.mao_percent,
        cushion_percent=body.cushion_percent,
    )
    return {"address": body.address, **result}


@router.post("/sheets/underwriting/push")
def push_underwriting(body: UnderwritingIn):
    """Append the reviewed numbers to the deal-analysis tab through the owner's webhook."""
    settings = get_settings()
    webhook = settings.google_sheet_webhook_url.strip()
    if not webhook:
        raise HTTPException(
            400,
            "No sheet webhook is configured. Google Sheets cannot be written without "
            "credentials, so add GOOGLE_SHEET_WEBHOOK_URL (an Apps Script web app) to the "
            "data folder's .env, then reload.",
        )
    result = sheets.underwriting(
        arv=body.arv,
        repairs=body.repairs,
        asking=body.asking,
        assignment_fee=body.assignment_fee,
        mao_percent=body.mao_percent,
        cushion_percent=body.cushion_percent,
    )
    payload = {
        "tab": settings.google_sheet_analysis_tab or "Deal Analysis",
        "address": body.address,
        "notes": body.notes or "",
        **result,
    }
    try:
        pushed = sheets.push_underwriting(webhook, payload)
    except sheets.SheetError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"address": body.address, **result, **pushed}
