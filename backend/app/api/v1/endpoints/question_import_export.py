import uuid
import hashlib
from typing import List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, UploadFile, File, Query, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy import desc

from backend.app.core.database import get_db
from backend.app.models.auth_rbac import Admin
from backend.app.models.question_import_export import QuestionImportJob, QuestionImportRow
from backend.app.core.logging import logger
from backend.app.services.rbac_service import get_current_admin, require_permission, has_permission
from backend.app.services.question_import_export_service import (
    generate_csv_template,
    generate_xlsx_template,
    parse_and_validate_file,
    execute_import_job,
    generate_error_report_csv,
    export_questions_service,
    MAX_IMPORT_FILE_SIZE_BYTES,
)
from backend.app.schemas.question_import_export import (
    ImportJobSummaryResponse,
    ImportRowResponse,
    ImportJobPreviewResponse,
    ImportConfirmRequest,
    ExportQuestionsRequest,
)
from backend.app.services.admin_cache_service import redis_cached_route, redis_invalidate_after
from backend.app.services.admin_cache_service import bump_cache_namespaces

router = APIRouter()


def _run_import_validation(
    session_factory,
    job_id: uuid.UUID,
    file_bytes: bytes,
    file_name: str,
    admin_id: uuid.UUID,
) -> None:
    db = session_factory()
    try:
        admin = db.query(Admin).filter(Admin.id == admin_id).first()
        if not admin:
            raise RuntimeError(f"Importing administrator [{admin_id}] no longer exists.")
        parse_and_validate_file(
            job_id=job_id,
            file_bytes=file_bytes,
            file_name=file_name,
            admin=admin,
            db=db,
        )
    except Exception:
        db.rollback()
        job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
        if job and job.status in ("uploaded", "validating"):
            job.status = "failed"
            job.error_summary = "An unexpected error occurred while validating the import."
            db.commit()
        logger.exception("Question import validation failed for job [%s].", job_id)
    finally:
        db.close()
        bump_cache_namespaces("question_import_history")


def _run_import_confirmation(
    session_factory,
    job_id: uuid.UUID,
    policy: str,
    duplicate_strategy: str,
    admin_id: uuid.UUID,
) -> None:
    db = session_factory()
    try:
        admin = db.query(Admin).filter(Admin.id == admin_id).first()
        if not admin:
            raise RuntimeError(f"Importing administrator [{admin_id}] no longer exists.")
        execute_import_job(
            job_id=job_id,
            policy=policy,
            duplicate_strategy=duplicate_strategy,
            admin=admin,
            db=db,
            claimed=True,
        )
    except Exception:
        db.rollback()
        job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
        if job and job.status == "importing":
            job.status = "failed"
            job.error_summary = "An unexpected error occurred while committing the import."
            db.commit()
        logger.exception("Question import execution failed for job [%s].", job_id)
    finally:
        db.close()
        bump_cache_namespaces(
            "question_import_history",
            "questions",
            "question_stats",
            "dashboard",
            "analytics",
            "quiz_generator",
        )


# ==============================================================================
# TEMPLATE DOWNLOADS
# ==============================================================================

@router.get("/import/template/csv", summary="Download CSV question import template")
def download_csv_template(
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Download standardized CSV template with instructions and multi-type question examples."""
    csv_content = generate_csv_template()
    return Response(
        content=csv_content.encode("utf-8-sig"),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="QUIZVERSE_Question_Import_Template.csv"'},
    )


@router.get("/import/template/xlsx", summary="Download Excel question import template")
def download_xlsx_template(
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Download standardized Excel .xlsx template with formatted columns and Instructions sheet."""
    xlsx_bytes = generate_xlsx_template()
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="QUIZVERSE_Question_Import_Template.xlsx"'},
    )


# ==============================================================================
# BULK IMPORT UPLOAD & VALIDATION
# ==============================================================================

@router.post("/import/upload", response_model=ImportJobSummaryResponse, summary="Upload question file for validation")
@redis_invalidate_after("question_import_history")
def upload_question_import_file(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """
    Upload an Excel or CSV file.
    Validates file format, size, checksum, column schema, question types, and academic hierarchy.
    Generates row-level validation reports before any database commit occurs.
    """
    filename = file.filename or "import.csv"
    ext = filename.split(".")[-1].lower() if "." in filename else ""

    if ext not in ("csv", "xlsx"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported file format. Only Microsoft Excel (.xlsx) and CSV (.csv) files are permitted.",
        )

    file_bytes = file.file.read(MAX_IMPORT_FILE_SIZE_BYTES + 1)
    if len(file_bytes) > MAX_IMPORT_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds maximum allowed upload size of {MAX_IMPORT_FILE_SIZE_BYTES // (1024 * 1024)} MB.",
        )

    if len(file_bytes) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    # Compute SHA-256 checksum
    file_checksum = hashlib.sha256(file_bytes).hexdigest()

    # Create staging job
    job = QuestionImportJob(
        id=uuid.uuid4(),
        uploaded_by=current_admin.id,
        file_name=filename,
        file_format=ext,
        file_size_bytes=len(file_bytes),
        file_checksum=file_checksum,
        status="uploaded",
    )
    db.add(job)
    db.commit()
    db.refresh(job)

    session_factory = sessionmaker(bind=db.get_bind(), expire_on_commit=False)
    background_tasks.add_task(
        _run_import_validation,
        session_factory,
        job.id,
        file_bytes,
        filename,
        current_admin.id,
    )

    return job


@router.get("/import/{job_id}/status", response_model=ImportJobSummaryResponse, summary="Get import job status")
def get_import_job_status(
    job_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Get the current state and metrics for an import job."""
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="You do not have permission to view another administrator's import job.")

    return job


@router.get("/import/{job_id}/preview", response_model=ImportJobPreviewResponse, summary="Get import rows preview")
def get_import_job_preview(
    job_id: uuid.UUID,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    status_filter: Optional[str] = Query(None, description="valid, invalid, warning, duplicate"),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Retrieve row-by-row validation results, questions, and detected warnings/errors."""
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="You do not have permission to inspect this import job.")

    query = db.query(QuestionImportRow).filter(QuestionImportRow.job_id == job_id)
    if status_filter:
        query = query.filter(QuestionImportRow.validation_status == status_filter)

    total_rows = query.count()
    rows = query.order_by(QuestionImportRow.row_number).offset(offset).limit(limit).all()

    return ImportJobPreviewResponse(
        job=job,
        rows=rows,
        total_rows_previewed=total_rows,
    )


@router.get("/import/{job_id}/errors", response_model=List[ImportRowResponse], summary="Get import errors only")
def get_import_job_errors(
    job_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Retrieve only rows containing validation errors or duplicates."""
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="Access denied.")

    rows = db.query(QuestionImportRow).filter(
        QuestionImportRow.job_id == job_id,
        QuestionImportRow.validation_status.in_(["invalid", "duplicate"]),
    ).order_by(QuestionImportRow.row_number).all()

    return rows


@router.get("/import/{job_id}/error-report", summary="Download CSV error report")
def download_error_report(
    job_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Download an actionable CSV error report mapping row numbers to exact validation errors."""
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="Access denied.")

    csv_data = generate_error_report_csv(job_id=job.id, db=db)
    return Response(
        content=csv_data.encode("utf-8-sig"),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="Import_Errors_{job.file_name}.csv"'},
    )


# ==============================================================================
# IMPORT CONFIRMATION & CANCELLATION
# ==============================================================================

@router.post("/import/{job_id}/confirm", response_model=ImportJobSummaryResponse, summary="Confirm and commit import job")
def confirm_import_job(
    job_id: uuid.UUID,
    payload: ImportConfirmRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """
    Explicitly commit validated rows to the Question Bank under chosen policy (import_valid or all_or_nothing).
    """
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="You are not authorized to confirm this import job.")

    if payload.policy == "all_or_nothing" and job.invalid_rows > 0:
        raise HTTPException(
            status_code=400,
            detail=f"All-or-Nothing policy selected but {job.invalid_rows} invalid rows exist. Please fix errors and re-upload.",
        )

    updated = db.query(QuestionImportJob).filter(
        QuestionImportJob.id == job_id,
        QuestionImportJob.status.in_(("awaiting_confirmation", "validation_completed")),
        QuestionImportJob.imported_rows == 0,
    ).update(
        {
            QuestionImportJob.status: "importing",
            QuestionImportJob.import_policy: payload.policy,
            QuestionImportJob.duplicate_strategy: payload.duplicate_strategy,
        },
        synchronize_session=False,
    )
    if updated != 1:
        db.rollback()
        raise HTTPException(status_code=409, detail="Import job has already been processed or is currently executing.")

    db.commit()
    db.refresh(job)
    session_factory = sessionmaker(bind=db.get_bind(), expire_on_commit=False)
    background_tasks.add_task(
        _run_import_confirmation,
        session_factory,
        job.id,
        payload.policy,
        payload.duplicate_strategy,
        current_admin.id,
    )
    updated_job = job
    return updated_job


@router.post("/import/{job_id}/cancel", response_model=ImportJobSummaryResponse, summary="Cancel an import job")
@redis_invalidate_after("question_import_history")
def cancel_import_job(
    job_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Cancel a validated import job before confirmation."""
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="Access denied.")

    if job.status not in ("validation_completed", "awaiting_confirmation", "failed"):
        raise HTTPException(status_code=400, detail=f"Cannot cancel a job in status '{job.status}'.")

    job.status = "cancelled"
    db.commit()
    db.refresh(job)
    return job


# ==============================================================================
# IMPORT HISTORY
# ==============================================================================

@router.get("/import/history", response_model=List[ImportJobSummaryResponse], summary="List import job history")
@redis_cached_route("question_import_history", ttl_seconds=180, scope="auto")
def get_import_history(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """
    List historical import jobs.
    Super Admin views all jobs; User Admin views only their own jobs.
    """
    query = db.query(QuestionImportJob)
    if not current_admin.is_super_admin:
        query = query.filter(QuestionImportJob.uploaded_by == current_admin.id)

    jobs = query.order_by(desc(QuestionImportJob.created_at)).offset(offset).limit(limit).all()
    return jobs


@router.get("/import/history/{job_id}", response_model=ImportJobSummaryResponse, summary="Get historical import job detail")
@redis_cached_route("question_import_history", ttl_seconds=180, scope="auto")
def get_import_history_detail(
    job_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(require_permission("question.import")),
):
    """Retrieve full metadata for a specific historical import job."""
    job = db.query(QuestionImportJob).filter(QuestionImportJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found.")

    if not current_admin.is_super_admin and job.uploaded_by != current_admin.id:
        raise HTTPException(status_code=403, detail="Access denied.")

    return job


# ==============================================================================
# BULK EXPORT
# ==============================================================================

@router.post("/export", summary="Export questions to Excel or CSV")
def export_questions_endpoint(
    payload: ExportQuestionsRequest,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """
    Export questions with academic filters, RBAC scoping, answer-key security, and formula injection protection.
    Question-only export excludes answers and explanations.
    Administrative answer-key export requires 'question.answer.view'.
    """
    filters = {
        "subject_id": payload.subject_id,
        "topic_id": payload.topic_id,
        "question_type": payload.question_type,
        "difficulty": payload.difficulty,
        "status": payload.status,
    }

    file_bytes, filename, media_type = export_questions_service(
        filters=filters,
        export_format=payload.export_format,
        export_mode=payload.export_mode,
        admin=current_admin,
        db=db,
    )

    return Response(
        content=file_bytes,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
