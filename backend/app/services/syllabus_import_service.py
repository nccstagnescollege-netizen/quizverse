"""Syllabus Bulk Import service supporting CSV, Excel (.xlsx), strict validation, dry-run preview, and commit."""

import csv
import io
import re
import uuid
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from sqlalchemy.orm import Session

from backend.app.models.academic import Chapter, Subject, Topic, Unit
from backend.app.models.auth_rbac import Admin
from backend.app.schemas.academic import (
    SyllabusBulkImportErrorItem,
    SyllabusBulkImportResponse,
    SyllabusBulkPreviewResponse,
    SyllabusBulkPreviewRowResult,
    SyllabusBulkRow,
    SyllabusDuplicateDetail,
)
from backend.app.services.audit_service import log_audit_event
from backend.app.services.rbac_service import check_academic_scope

TEMPLATE_COLUMNS = [
    "unit_number",
    "unit_code",
    "unit_name",
    "unit_description",
    "chapter_number",
    "chapter_code",
    "chapter_name",
    "chapter_description",
    "topic_code",
    "topic_name",
    "topic_description",
]

HEADER_ALIASES = {
    "unit_no": "unit_number",
    "unit_num": "unit_number",
    "unit_number": "unit_number",
    "unit": "unit_name",
    "unit_title": "unit_name",
    "unit_name": "unit_name",
    "unit_code": "unit_code",
    "unit_desc": "unit_description",
    "unit_description": "unit_description",
    "chapter_no": "chapter_number",
    "chapter_num": "chapter_number",
    "chapter_number": "chapter_number",
    "chapter": "chapter_name",
    "chapter_title": "chapter_name",
    "chapter_name": "chapter_name",
    "chapter_code": "chapter_code",
    "chapter_desc": "chapter_description",
    "chapter_description": "chapter_description",
    "topic": "topic_name",
    "topic_title": "topic_name",
    "topic_name": "topic_name",
    "topic_code": "topic_code",
    "topic_desc": "topic_description",
    "topic_description": "topic_description",
}


def _clean_str(val: Any) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip()
    return s if s else None


def _parse_strict_positive_int(val: Any, field_name: str) -> Tuple[Optional[int], Optional[str]]:
    """Validate optional positive integer field without silently ignoring invalid values."""
    if val is None:
        return None, None
    if isinstance(val, bool):
        return None, f"Invalid {field_name} '{val}' (must be a positive integer >= 1)."
    if isinstance(val, int):
        if val < 1:
            return None, f"Invalid {field_name} '{val}' (must be >= 1)."
        return val, None
    if isinstance(val, float):
        if not val.is_integer() or val < 1:
            return None, f"Invalid {field_name} '{val}' (must be a whole integer >= 1)."
        return int(val), None

    s = str(val).strip()
    if not s:
        return None, None
    if re.fullmatch(r"[+-]?\d+(?:\.0+)?", s):
        num = int(float(s))
        if num < 1:
            return None, f"Invalid {field_name} '{s}' (must be >= 1)."
        return num, None
    return None, f"Invalid {field_name} '{s}' (must be a positive integer >= 1)."


def _normalize_header(raw: Any) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", str(raw or "").strip().lower()).strip("_")
    return HEADER_ALIASES.get(s, s)


def _sample_rows(subject_code: str) -> List[List[Any]]:
    code = (subject_code or "CS101").strip().upper()
    return [
        [
            1,
            f"{code}-U1",
            "Foundations & Problem Solving",
            "Core introductory concepts",
            1,
            f"{code}-U1-CH1",
            "Intelligent Agents",
            "Agent architectures and environments",
            f"{code}-U1-CH1-T1",
            "PEAS Representation",
            "Performance, Environment, Actuators, Sensors",
        ],
        [
            1,
            f"{code}-U1",
            "Foundations & Problem Solving",
            "Core introductory concepts",
            1,
            f"{code}-U1-CH1",
            "Intelligent Agents",
            "Agent architectures and environments",
            f"{code}-U1-CH1-T2",
            "Rationality & Autonomy",
            "Rational agent decision criteria",
        ],
        [
            2,
            f"{code}-U2",
            "Search & Optimization",
            "Uninformed and heuristic search",
            1,
            f"{code}-U2-CH1",
            "Heuristic Search",
            "Informed pathfinding algorithms",
            f"{code}-U2-CH1-T1",
            "A* Search Algorithm",
            "Admissible and consistent heuristics",
        ],
    ]


def generate_syllabus_csv_template(subject_code: str = "CS101") -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(TEMPLATE_COLUMNS)
    for row in _sample_rows(subject_code):
        writer.writerow(row)
    return buf.getvalue()


def generate_syllabus_xlsx_template(subject_code: str = "CS101") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Syllabus"

    header_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")

    ws.append(TEMPLATE_COLUMNS)
    for col_idx, col_name in enumerate(TEMPLATE_COLUMNS, start=1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        ws.column_dimensions[cell.column_letter].width = max(18, len(col_name) + 4)

    for row in _sample_rows(subject_code):
        ws.append(row)

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


class _StagingRow:
    __slots__ = ("row_number", "raw", "pre_errors", "pre_warnings", "model")

    def __init__(
        self,
        row_number: int,
        raw: Dict[str, Any],
        pre_errors: List[str],
        pre_warnings: List[str],
        model: Optional[SyllabusBulkRow],
    ):
        self.row_number = row_number
        self.raw = raw
        self.pre_errors = pre_errors
        self.pre_warnings = pre_warnings
        self.model = model


def _validate_raw_record_to_stage(
    row_idx: int,
    rec: Dict[str, Any],
    last_unit: Dict[str, Any],
    last_chapter: Dict[str, Any],
) -> _StagingRow:
    errors: List[str] = []
    warnings: List[str] = []

    raw_unit_name = _clean_str(rec.get("unit_name"))
    raw_unit_code = _clean_str(rec.get("unit_code"))
    raw_unit_num_val = rec.get("unit_number")
    raw_unit_desc = _clean_str(rec.get("unit_description"))

    unit_number, unit_num_err = _parse_strict_positive_int(raw_unit_num_val, "unit_number")
    if unit_num_err:
        errors.append(unit_num_err)

    unit_name = raw_unit_name
    unit_code = raw_unit_code
    unit_desc = raw_unit_desc

    # Sparse carry-forward only when ALL unit identifiers are omitted and prior unit exists
    if unit_name:
        if len(unit_name) < 2:
            errors.append(f"unit_name '{unit_name}' must be at least 2 characters.")
        if len(unit_name) > 255:
            errors.append("unit_name cannot exceed 255 characters.")
        if unit_code and len(unit_code) > 64:
            errors.append("unit_code cannot exceed 64 characters.")
        last_unit.clear()
        last_unit.update(
            {
                "unit_name": unit_name,
                "unit_code": unit_code,
                "unit_number": unit_number,
                "unit_description": unit_desc,
            }
        )
        last_chapter.clear()
    elif raw_unit_code or _clean_str(raw_unit_num_val) is not None:
        errors.append("Missing required 'unit_name' (unit_code/unit_number provided without unit_name).")
    elif last_unit:
        unit_name = last_unit["unit_name"]
        unit_code = last_unit.get("unit_code")
        unit_number = unit_number or last_unit.get("unit_number")
        unit_desc = unit_desc or last_unit.get("unit_description")
    else:
        errors.append("Missing required 'unit_name'.")

    raw_chap_name = _clean_str(rec.get("chapter_name"))
    raw_chap_code = _clean_str(rec.get("chapter_code"))
    raw_chap_num_val = rec.get("chapter_number")
    raw_chap_desc = _clean_str(rec.get("chapter_description"))

    chapter_number, chap_num_err = _parse_strict_positive_int(raw_chap_num_val, "chapter_number")
    if chap_num_err:
        errors.append(chap_num_err)

    raw_topic_name = _clean_str(rec.get("topic_name"))
    raw_topic_code = _clean_str(rec.get("topic_code"))
    raw_topic_desc = _clean_str(rec.get("topic_description"))

    chapter_name = raw_chap_name
    chapter_code = raw_chap_code
    chapter_desc = raw_chap_desc

    if chapter_name:
        if len(chapter_name) < 2:
            errors.append(f"chapter_name '{chapter_name}' must be at least 2 characters.")
        if len(chapter_name) > 255:
            errors.append("chapter_name cannot exceed 255 characters.")
        if chapter_code and len(chapter_code) > 64:
            errors.append("chapter_code cannot exceed 64 characters.")
        last_chapter.clear()
        last_chapter.update(
            {
                "chapter_name": chapter_name,
                "chapter_code": chapter_code,
                "chapter_number": chapter_number,
                "chapter_description": chapter_desc,
            }
        )
    elif raw_chap_code or _clean_str(raw_chap_num_val) is not None:
        errors.append("Missing 'chapter_name' (chapter_code or chapter_number provided without chapter_name).")
    elif raw_topic_name and last_chapter:
        chapter_name = last_chapter["chapter_name"]
        chapter_code = last_chapter.get("chapter_code")
        chapter_number = chapter_number or last_chapter.get("chapter_number")
        chapter_desc = chapter_desc or last_chapter.get("chapter_description")
    elif raw_topic_name and not chapter_name:
        errors.append(
            f"Topic '{raw_topic_name}' requires a 'chapter_name' on this row or a previous row in the same unit."
        )

    if raw_topic_code and not raw_topic_name:
        errors.append(f"topic_code '{raw_topic_code}' provided without 'topic_name'.")
    if raw_topic_name:
        if len(raw_topic_name) < 2:
            errors.append(f"topic_name '{raw_topic_name}' must be at least 2 characters.")
        if len(raw_topic_name) > 255:
            errors.append("topic_name cannot exceed 255 characters.")
    if raw_topic_code and len(raw_topic_code) > 64:
        errors.append("topic_code cannot exceed 64 characters.")

    raw_snapshot = {
        "unit_number": unit_number if unit_num_err is None else raw_unit_num_val,
        "unit_code": unit_code,
        "unit_name": unit_name,
        "chapter_number": chapter_number if chap_num_err is None else raw_chap_num_val,
        "chapter_code": chapter_code,
        "chapter_name": chapter_name,
        "topic_code": raw_topic_code,
        "topic_name": raw_topic_name,
    }

    model: Optional[SyllabusBulkRow] = None
    if not errors and unit_name:
        try:
            model = SyllabusBulkRow(
                unit_number=unit_number,
                unit_code=unit_code,
                unit_name=unit_name,
                unit_description=unit_desc,
                chapter_number=chapter_number,
                chapter_code=chapter_code,
                chapter_name=chapter_name,
                chapter_description=chapter_desc,
                topic_code=raw_topic_code,
                topic_name=raw_topic_name,
                topic_description=raw_topic_desc,
            )
        except Exception as e:
            errors.append(str(e))

    return _StagingRow(
        row_number=row_idx,
        raw=raw_snapshot,
        pre_errors=errors,
        pre_warnings=warnings,
        model=model,
    )


def parse_syllabus_upload_to_stage(
    filename: str,
    content: bytes,
) -> Tuple[List[_StagingRow], List[SyllabusBulkImportErrorItem]]:
    """Parse CSV or XLSX syllabus file into staged rows preserving per-row validation errors."""
    lower_name = (filename or "").lower()
    raw_records: List[Tuple[int, Dict[str, Any]]] = []
    headers: List[str] = []

    if lower_name.endswith(".xlsx"):
        try:
            wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
            ws = wb.active
            rows_iter = ws.iter_rows(values_only=True)
            header_row = next(rows_iter, None)
            if not header_row:
                return [], [SyllabusBulkImportErrorItem(row=1, message="Excel file is empty.")]
            headers = [_normalize_header(h) for h in header_row]
            for row_idx, values in enumerate(rows_iter, start=2):
                if values is None or all(_clean_str(v) is None for v in values):
                    continue
                rec = {
                    headers[idx]: values[idx]
                    for idx in range(min(len(headers), len(values)))
                    if headers[idx]
                }
                raw_records.append((row_idx, rec))
        except Exception as e:
            return [], [SyllabusBulkImportErrorItem(row=1, message=f"Invalid Excel (.xlsx) file: {e}")]
    elif lower_name.endswith(".csv"):
        decoded: Optional[str] = None
        for enc in ("utf-8-sig", "utf-8", "latin-1"):
            try:
                decoded = content.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if decoded is None:
            return [], [SyllabusBulkImportErrorItem(row=1, message="Unable to decode CSV file encoding.")]
        reader = csv.DictReader(io.StringIO(decoded))
        if not reader.fieldnames:
            return [], [SyllabusBulkImportErrorItem(row=1, message="CSV file has no header row.")]
        headers = [_normalize_header(h) for h in reader.fieldnames if h]
        for row_idx, raw_row in enumerate(reader, start=2):
            rec = {_normalize_header(k): v for k, v in raw_row.items() if k}
            if all(_clean_str(v) is None for v in rec.values()):
                continue
            raw_records.append((row_idx, rec))
    else:
        return [], [
            SyllabusBulkImportErrorItem(
                row=1,
                message="Unsupported file format. Only .csv and .xlsx files are permitted.",
            )
        ]

    if "unit_name" not in headers and "unit_code" not in headers:
        return [], [
            SyllabusBulkImportErrorItem(
                row=1,
                message="Missing required 'unit_name' column in file header. Please download and use the template.",
            )
        ]

    if not raw_records:
        return [], [SyllabusBulkImportErrorItem(row=1, message="File contains headers but no data rows.")]

    staged: List[_StagingRow] = []
    last_unit: Dict[str, Any] = {}
    last_chapter: Dict[str, Any] = {}
    for row_idx, rec in raw_records:
        staged.append(_validate_raw_record_to_stage(row_idx, rec, last_unit, last_chapter))
    return staged, []


def stage_json_rows(rows: List[SyllabusBulkRow]) -> List[_StagingRow]:
    staged: List[_StagingRow] = []
    last_unit: Dict[str, Any] = {}
    last_chapter: Dict[str, Any] = {}
    for idx, r in enumerate(rows, start=1):
        rec = r.model_dump()
        staged.append(_validate_raw_record_to_stage(idx, rec, last_unit, last_chapter))
    return staged


def _unique_auto_unit_code(db: Session, base_prefix: str, unit_num: int) -> str:
    candidate = f"{base_prefix}-U{unit_num}"[:64]
    suffix = 1
    while db.query(Unit.id).filter(Unit.unit_code == candidate).first() is not None:
        candidate = f"{base_prefix}-U{unit_num}-{suffix}"[:64]
        suffix += 1
    return candidate


def _execute_staged_syllabus_import(
    db: Session,
    admin: Admin,
    subject_id: uuid.UUID,
    staged_rows: List[_StagingRow],
    *,
    dry_run: bool,
    policy: str = "import_valid",
    duplicate_strategy: str = "skip",
    import_descriptions: bool = True,
    file_name: Optional[str] = None,
) -> Dict[str, Any]:
    """Unified dry-run preview and transactional execution engine."""
    subject = db.query(Subject).filter(Subject.id == subject_id, Subject.status != "archived").first()
    if not subject:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subject not found.")

    if not check_academic_scope(db, admin, subject_id=subject_id, strict_for_user_admin=True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: Subject is outside your assigned academic scope.",
        )

    existing_units = (
        db.query(Unit)
        .filter(Unit.subject_id == subject_id, Unit.status != "archived")
        .order_by(Unit.display_order)
        .all()
    )
    pre_existing_unit_ids = {u.id for u in existing_units}
    units_by_code: Dict[str, Unit] = {u.unit_code.upper(): u for u in existing_units if u.unit_code}
    units_by_name: Dict[str, Unit] = {u.unit_name.strip().lower(): u for u in existing_units}
    next_unit_num = max([u.unit_number for u in existing_units], default=0) + 1
    next_unit_order = max([u.display_order for u in existing_units], default=-1) + 1

    pre_existing_chapter_ids: set = set()
    chapters_by_unit: Dict[uuid.UUID, Dict[str, Chapter]] = {}
    chapters_by_unit_name: Dict[uuid.UUID, Dict[str, Chapter]] = {}
    pre_existing_topic_ids: set = set()
    topics_by_chapter: Dict[uuid.UUID, Dict[str, Topic]] = {}
    topics_by_chapter_code: Dict[uuid.UUID, Dict[str, Topic]] = {}

    seen_unit_ids_in_batch = set()
    reused_existing_unit_ids = set()
    seen_chapter_ids_in_batch = set()
    reused_existing_chapter_ids = set()

    units_created = 0
    chapters_created = 0
    topics_created = 0
    topics_skipped = 0

    preview_rows: List[SyllabusBulkPreviewRowResult] = []
    errors: List[SyllabusBulkImportErrorItem] = []
    warnings_out: List[SyllabusBulkImportErrorItem] = []
    skipped_duplicates: List[SyllabusDuplicateDetail] = []

    subject_prefix = re.sub(r"[^A-Za-z0-9_-]", "", (subject.subject_code or "SUBJ").upper())[:24] or "SUBJ"

    # When dry_run=True we wrap all tentative DB flushes inside an outer savepoint and roll back cleanly at the end.
    outer_sp = db.begin_nested() if dry_run else None

    try:
        for st in staged_rows:
            row_errors = list(st.pre_errors)
            row_warnings = list(st.pre_warnings)
            row_duplicate_info: Optional[SyllabusDuplicateDetail] = None
            row_model = st.model

            if not row_errors and row_model is not None:
                try:
                    with db.begin_nested():
                        # 1. UNIT RESOLUTION & CODE/NAME MISMATCH DETECTION
                        u_name_clean = row_model.unit_name.strip()
                        u_name_key = u_name_clean.lower()
                        u_code_explicit = row_model.unit_code.strip().upper() if row_model.unit_code else None

                        unit_obj: Optional[Unit] = None
                        if u_code_explicit and u_code_explicit in units_by_code:
                            cand_u = units_by_code[u_code_explicit]
                            if cand_u.unit_name.strip().lower() != u_name_key:
                                raise ValueError(
                                    f"Code/name mismatch: Unit code '{u_code_explicit}' belongs to '{cand_u.unit_name}', not '{u_name_clean}'."
                                )
                            unit_obj = cand_u
                        elif u_name_key in units_by_name:
                            cand_u = units_by_name[u_name_key]
                            if u_code_explicit and cand_u.unit_code and cand_u.unit_code.upper() != u_code_explicit:
                                raise ValueError(
                                    f"Code/name mismatch: Unit '{cand_u.unit_name}' already uses code '{cand_u.unit_code}', not '{u_code_explicit}'."
                                )
                            unit_obj = cand_u

                        unit_was_already_known = False
                        if unit_obj is not None:
                            unit_was_already_known = True
                            if unit_obj.id in pre_existing_unit_ids:
                                reused_existing_unit_ids.add(unit_obj.id)
                            seen_unit_ids_in_batch.add(unit_obj.id)
                        else:
                            if u_code_explicit:
                                global_conflict = db.query(Unit).filter(Unit.unit_code == u_code_explicit).first()
                                if global_conflict:
                                    if global_conflict.subject_id != subject_id:
                                        raise ValueError(
                                            f"Unit code '{u_code_explicit}' is already registered under another subject."
                                        )
                                    if global_conflict.status == "archived":
                                        global_conflict.status = "active"
                                        global_conflict.unit_name = u_name_clean
                                        unit_obj = global_conflict
                                        reused_existing_unit_ids.add(unit_obj.id)
                                        seen_unit_ids_in_batch.add(unit_obj.id)
                                        row_warnings.append(
                                            f"Reactivated previously archived unit '{u_code_explicit}'."
                                        )
                            if unit_obj is None:
                                u_num = row_model.unit_number or next_unit_num
                                next_unit_num = max(next_unit_num, u_num + 1)
                                u_code = u_code_explicit or _unique_auto_unit_code(db, subject_prefix, u_num)
                                if not u_code_explicit:
                                    row_warnings.append(f"Auto-assigned unit_code '{u_code}'.")
                                unit_obj = Unit(
                                    subject_id=subject_id,
                                    unit_number=u_num,
                                    unit_name=u_name_clean,
                                    unit_code=u_code,
                                    description=row_model.unit_description if import_descriptions else None,
                                    display_order=next_unit_order,
                                    status="active",
                                )
                                next_unit_order += 1
                                db.add(unit_obj)
                                db.flush()
                                units_created += 1
                                seen_unit_ids_in_batch.add(unit_obj.id)

                            units_by_code[unit_obj.unit_code.upper()] = unit_obj
                            units_by_name[unit_obj.unit_name.strip().lower()] = unit_obj

                        row_model = row_model.model_copy(update={"unit_code": unit_obj.unit_code, "unit_number": unit_obj.unit_number})

                        # 2. CHAPTER RESOLUTION & CODE/NAME MISMATCH DETECTION
                        if unit_obj.id not in chapters_by_unit:
                            existing_chaps = (
                                db.query(Chapter)
                                .filter(Chapter.unit_id == unit_obj.id, Chapter.status != "archived")
                                .order_by(Chapter.display_order)
                                .all()
                            )
                            for c in existing_chaps:
                                pre_existing_chapter_ids.add(c.id)
                            chapters_by_unit[unit_obj.id] = {c.chapter_code.upper(): c for c in existing_chaps if c.chapter_code}
                            chapters_by_unit_name[unit_obj.id] = {c.chapter_name.strip().lower(): c for c in existing_chaps}

                        has_chapter = bool(row_model.chapter_name or row_model.chapter_code)
                        if not has_chapter:
                            if unit_was_already_known:
                                reason = (
                                    f"Unit '{unit_obj.unit_name}' ({unit_obj.unit_code}) already exists in database."
                                    if unit_obj.id in pre_existing_unit_ids
                                    else f"Duplicate unit '{unit_obj.unit_name}' ({unit_obj.unit_code}) repeated in upload."
                                )
                                row_duplicate_info = SyllabusDuplicateDetail(
                                    row=st.row_number,
                                    entity_type="unit",
                                    code=unit_obj.unit_code,
                                    name=unit_obj.unit_name,
                                    reason=reason,
                                )
                        else:
                            c_name_clean = (row_model.chapter_name or "").strip()
                            c_name_key = c_name_clean.lower()
                            c_code_explicit = row_model.chapter_code.strip().upper() if row_model.chapter_code else None
                            u_chaps_code = chapters_by_unit[unit_obj.id]
                            u_chaps_name = chapters_by_unit_name[unit_obj.id]

                            chap_obj: Optional[Chapter] = None
                            if c_code_explicit and c_code_explicit in u_chaps_code:
                                cand_c = u_chaps_code[c_code_explicit]
                                if cand_c.chapter_name.strip().lower() != c_name_key:
                                    raise ValueError(
                                        f"Code/name mismatch: Chapter code '{c_code_explicit}' in unit '{unit_obj.unit_code}' belongs to '{cand_c.chapter_name}', not '{c_name_clean}'."
                                    )
                                chap_obj = cand_c
                            elif c_name_key in u_chaps_name:
                                cand_c = u_chaps_name[c_name_key]
                                if c_code_explicit and cand_c.chapter_code and cand_c.chapter_code.upper() != c_code_explicit:
                                    raise ValueError(
                                        f"Code/name mismatch: Chapter '{cand_c.chapter_name}' in unit '{unit_obj.unit_code}' already uses code '{cand_c.chapter_code}', not '{c_code_explicit}'."
                                    )
                                chap_obj = cand_c

                            chap_was_already_known = False
                            if chap_obj is not None:
                                chap_was_already_known = True
                                if chap_obj.id in pre_existing_chapter_ids:
                                    reused_existing_chapter_ids.add(chap_obj.id)
                                seen_chapter_ids_in_batch.add(chap_obj.id)
                            else:
                                existing_ch_nums = [c.chapter_number for c in u_chaps_code.values()]
                                c_num = row_model.chapter_number or (max(existing_ch_nums, default=0) + 1)
                                c_order = max([c.display_order for c in u_chaps_code.values()], default=-1) + 1
                                c_code = c_code_explicit
                                if not c_code:
                                    base_c = f"{unit_obj.unit_code}-CH{c_num}"[:64]
                                    c_code = base_c
                                    suf = 1
                                    while c_code in u_chaps_code:
                                        c_code = f"{unit_obj.unit_code}-CH{c_num}-{suf}"[:64]
                                        suf += 1
                                    row_warnings.append(f"Auto-assigned chapter_code '{c_code}'.")

                                archived_chap = (
                                    db.query(Chapter)
                                    .filter(Chapter.unit_id == unit_obj.id, Chapter.chapter_code == c_code)
                                    .first()
                                )
                                if archived_chap:
                                    archived_chap.status = "active"
                                    archived_chap.chapter_name = c_name_clean
                                    if import_descriptions:
                                        archived_chap.description = row_model.chapter_description or archived_chap.description
                                    chap_obj = archived_chap
                                    reused_existing_chapter_ids.add(chap_obj.id)
                                    row_warnings.append(f"Reactivated previously archived chapter '{c_code}'.")
                                else:
                                    chap_obj = Chapter(
                                        unit_id=unit_obj.id,
                                        chapter_number=c_num,
                                        chapter_name=c_name_clean,
                                        chapter_code=c_code,
                                        description=row_model.chapter_description if import_descriptions else None,
                                        display_order=c_order,
                                        status="active",
                                    )
                                    db.add(chap_obj)
                                    db.flush()
                                    chapters_created += 1

                                seen_chapter_ids_in_batch.add(chap_obj.id)
                                u_chaps_code[chap_obj.chapter_code.upper()] = chap_obj
                                u_chaps_name[chap_obj.chapter_name.strip().lower()] = chap_obj

                            row_model = row_model.model_copy(
                                update={"chapter_code": chap_obj.chapter_code, "chapter_number": chap_obj.chapter_number}
                            )

                            # 3. TOPIC RESOLUTION, DUPLICATE DETECTION & CODE/NAME MISMATCH
                            if chap_obj.id not in topics_by_chapter:
                                existing_topics = (
                                    db.query(Topic)
                                    .filter(Topic.chapter_id == chap_obj.id, Topic.status != "archived")
                                    .order_by(Topic.display_order)
                                    .all()
                                )
                                for t in existing_topics:
                                    pre_existing_topic_ids.add(t.id)
                                topics_by_chapter[chap_obj.id] = {t.topic_name.strip().lower(): t for t in existing_topics}
                                topics_by_chapter_code[chap_obj.id] = {
                                    t.topic_code.strip().upper(): t for t in existing_topics if t.topic_code
                                }

                            if not row_model.topic_name:
                                if chap_was_already_known:
                                    reason = (
                                        f"Chapter '{chap_obj.chapter_name}' ({chap_obj.chapter_code}) already exists in unit '{unit_obj.unit_code}'."
                                        if chap_obj.id in pre_existing_chapter_ids
                                        else f"Duplicate chapter '{chap_obj.chapter_name}' ({chap_obj.chapter_code}) repeated in upload."
                                    )
                                    row_duplicate_info = SyllabusDuplicateDetail(
                                        row=st.row_number,
                                        entity_type="chapter",
                                        code=chap_obj.chapter_code,
                                        name=chap_obj.chapter_name,
                                        reason=reason,
                                    )
                            else:
                                t_name_clean = row_model.topic_name.strip()
                                t_name_key = t_name_clean.lower()
                                t_code_explicit = row_model.topic_code.strip().upper() if row_model.topic_code else None
                                ch_topics_name = topics_by_chapter[chap_obj.id]
                                ch_topics_code = topics_by_chapter_code[chap_obj.id]

                                dup_topic_obj: Optional[Topic] = None
                                if t_code_explicit and t_code_explicit in ch_topics_code:
                                    cand_t = ch_topics_code[t_code_explicit]
                                    if cand_t.topic_name.strip().lower() != t_name_key:
                                        raise ValueError(
                                            f"Code/name mismatch: Topic code '{t_code_explicit}' in chapter '{chap_obj.chapter_code}' belongs to '{cand_t.topic_name}', not '{t_name_clean}'."
                                        )
                                    dup_topic_obj = cand_t
                                elif t_name_key in ch_topics_name:
                                    cand_t = ch_topics_name[t_name_key]
                                    if t_code_explicit and cand_t.topic_code and cand_t.topic_code.upper() != t_code_explicit:
                                        raise ValueError(
                                            f"Code/name mismatch: Topic '{cand_t.topic_name}' in chapter '{chap_obj.chapter_code}' already uses code '{cand_t.topic_code}', not '{t_code_explicit}'."
                                        )
                                    dup_topic_obj = cand_t

                                if dup_topic_obj is not None:
                                    topics_skipped += 1
                                    reason = (
                                        f"Topic '{dup_topic_obj.topic_name}' already exists in chapter '{chap_obj.chapter_name}' ({chap_obj.chapter_code})."
                                        if dup_topic_obj.id in pre_existing_topic_ids
                                        else f"Duplicate topic '{dup_topic_obj.topic_name}' repeated within chapter '{chap_obj.chapter_code}' in this upload."
                                    )
                                    row_duplicate_info = SyllabusDuplicateDetail(
                                        row=st.row_number,
                                        entity_type="topic",
                                        code=dup_topic_obj.topic_code,
                                        name=dup_topic_obj.topic_name,
                                        reason=reason,
                                    )
                                else:
                                    t_num = len(ch_topics_name) + 1
                                    t_code = t_code_explicit or f"{chap_obj.chapter_code}-T{t_num}"[:64]
                                    if not t_code_explicit:
                                        suf = 1
                                        while t_code in ch_topics_code:
                                            t_code = f"{chap_obj.chapter_code}-T{t_num}-{suf}"[:64]
                                            suf += 1
                                    t_order = max([t.display_order for t in ch_topics_name.values()], default=-1) + 1
                                    topic_obj = Topic(
                                        chapter_id=chap_obj.id,
                                        topic_name=t_name_clean,
                                        topic_code=t_code,
                                        description=row_model.topic_description if import_descriptions else None,
                                        display_order=t_order,
                                        status="active",
                                    )
                                    db.add(topic_obj)
                                    db.flush()
                                    topics_created += 1
                                    ch_topics_name[t_name_key] = topic_obj
                                    if topic_obj.topic_code:
                                        ch_topics_code[topic_obj.topic_code.upper()] = topic_obj
                                    row_model = row_model.model_copy(update={"topic_code": topic_obj.topic_code})
                except Exception as row_err:
                    row_errors.append(str(row_err))

            if not dry_run and row_duplicate_info is not None and duplicate_strategy == "fail":
                row_errors.append(f"Duplicate rejected: {row_duplicate_info.reason}")

            if row_errors:
                v_status = "invalid"
                for msg in row_errors:
                    errors.append(SyllabusBulkImportErrorItem(row=st.row_number, message=msg))
            elif row_duplicate_info is not None:
                v_status = "duplicate"
                skipped_duplicates.append(row_duplicate_info)
                row_warnings.append(row_duplicate_info.reason)
            elif row_warnings:
                v_status = "warning"
                for w_msg in row_warnings:
                    warnings_out.append(SyllabusBulkImportErrorItem(row=st.row_number, message=w_msg))
            else:
                v_status = "valid"

            raw_or_model = row_model.model_dump() if row_model else st.raw
            preview_rows.append(
                SyllabusBulkPreviewRowResult(
                    row_number=st.row_number,
                    validation_status=v_status,
                    unit_number=raw_or_model.get("unit_number") if isinstance(raw_or_model.get("unit_number"), int) else None,
                    unit_code=raw_or_model.get("unit_code"),
                    unit_name=raw_or_model.get("unit_name"),
                    unit_description=raw_or_model.get("unit_description") if import_descriptions else None,
                    chapter_number=raw_or_model.get("chapter_number") if isinstance(raw_or_model.get("chapter_number"), int) else None,
                    chapter_code=raw_or_model.get("chapter_code"),
                    chapter_name=raw_or_model.get("chapter_name"),
                    chapter_description=raw_or_model.get("chapter_description") if import_descriptions else None,
                    topic_code=raw_or_model.get("topic_code"),
                    topic_name=raw_or_model.get("topic_name"),
                    topic_description=raw_or_model.get("topic_description") if import_descriptions else None,
                    parsed_data=row_model,
                    errors=row_errors,
                    warnings=row_warnings,
                    is_duplicate=(row_duplicate_info is not None),
                )
            )

        if dry_run:
            if outer_sp is not None:
                outer_sp.rollback()
            db.expire_all()
            valid_count = sum(1 for r in preview_rows if r.validation_status == "valid")
            invalid_count = sum(1 for r in preview_rows if r.validation_status == "invalid")
            dup_count = sum(1 for r in preview_rows if r.validation_status == "duplicate")
            warn_count = sum(1 for r in preview_rows if r.validation_status == "warning")
            return {
                "preview": SyllabusBulkPreviewResponse(
                    subject_id=subject.id,
                    subject_code=subject.subject_code,
                    subject_name=subject.subject_name,
                    file_name=file_name,
                    total_rows=len(preview_rows),
                    valid_rows=valid_count,
                    invalid_rows=invalid_count,
                    duplicate_rows=dup_count,
                    warning_rows=warn_count,
                    units_to_create=units_created,
                    units_reused=len(reused_existing_unit_ids),
                    chapters_to_create=chapters_created,
                    chapters_reused=len(reused_existing_chapter_ids),
                    topics_to_create=topics_created,
                    rows=preview_rows,
                )
            }

        # Policy enforcement before commit
        if policy == "all_or_nothing" and len(errors) > 0:
            db.rollback()
            return {
                "import_result": SyllabusBulkImportResponse(
                    success=False,
                    subject_id=subject.id,
                    subject_code=subject.subject_code,
                    subject_name=subject.subject_name,
                    total_rows_processed=len(preview_rows),
                    units_created=0,
                    units_reused=0,
                    chapters_created=0,
                    chapters_reused=0,
                    topics_created=0,
                    topics_skipped=0,
                    skipped_duplicates=skipped_duplicates,
                    warnings=warnings_out,
                    errors=[
                        SyllabusBulkImportErrorItem(
                            row=0,
                            message=f"All-or-Nothing import aborted: {len(errors)} validation error(s) found.",
                        ),
                        *errors,
                    ],
                )
            }

        db.commit()
    except Exception:
        if dry_run and outer_sp is not None:
            outer_sp.rollback()
        else:
            db.rollback()
        raise

    log_audit_event(
        db,
        action="syllabus.bulk_import",
        entity_name="subjects",
        entity_id=subject.id,
        actor_id=admin.id,
        actor_email=admin.email,
        details={
            "subject_code": subject.subject_code,
            "units_created": units_created,
            "chapters_created": chapters_created,
            "topics_created": topics_created,
            "topics_skipped": topics_skipped,
            "errors_count": len(errors),
        },
    )

    return {
        "import_result": SyllabusBulkImportResponse(
            success=(units_created + chapters_created + topics_created > 0) or (len(errors) == 0),
            subject_id=subject.id,
            subject_code=subject.subject_code,
            subject_name=subject.subject_name,
            total_rows_processed=len(preview_rows),
            units_created=units_created,
            units_reused=len(reused_existing_unit_ids),
            chapters_created=chapters_created,
            chapters_reused=len(reused_existing_chapter_ids),
            topics_created=topics_created,
            topics_skipped=topics_skipped,
            skipped_duplicates=skipped_duplicates,
            warnings=warnings_out,
            errors=errors,
        )
    }


def preview_syllabus_upload(
    db: Session,
    admin: Admin,
    subject_id: uuid.UUID,
    filename: str,
    content: bytes,
    *,
    import_descriptions: bool = True,
) -> SyllabusBulkPreviewResponse:
    staged, fatal_errors = parse_syllabus_upload_to_stage(filename, content)
    if fatal_errors and not staged:
        subject = db.query(Subject).filter(Subject.id == subject_id, Subject.status != "archived").first()
        if not subject:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subject not found.")
        return SyllabusBulkPreviewResponse(
            subject_id=subject.id,
            subject_code=subject.subject_code,
            subject_name=subject.subject_name,
            file_name=filename,
            total_rows=len(fatal_errors),
            valid_rows=0,
            invalid_rows=len(fatal_errors),
            duplicate_rows=0,
            warning_rows=0,
            units_to_create=0,
            units_reused=0,
            chapters_to_create=0,
            chapters_reused=0,
            topics_to_create=0,
            rows=[
                SyllabusBulkPreviewRowResult(
                    row_number=err.row,
                    validation_status="invalid",
                    errors=[err.message],
                )
                for err in fatal_errors
            ],
        )

    out = _execute_staged_syllabus_import(
        db,
        admin,
        subject_id,
        staged,
        dry_run=True,
        import_descriptions=import_descriptions,
        file_name=filename,
    )
    return out["preview"]


def preview_syllabus_rows(
    db: Session,
    admin: Admin,
    subject_id: uuid.UUID,
    rows: List[SyllabusBulkRow],
    *,
    import_descriptions: bool = True,
) -> SyllabusBulkPreviewResponse:
    staged = stage_json_rows(rows)
    out = _execute_staged_syllabus_import(
        db,
        admin,
        subject_id,
        staged,
        dry_run=True,
        import_descriptions=import_descriptions,
        file_name="pasted-outline",
    )
    return out["preview"]


def execute_syllabus_rows_import(
    db: Session,
    admin: Admin,
    subject_id: uuid.UUID,
    rows: List[SyllabusBulkRow],
    *,
    policy: str = "import_valid",
    duplicate_strategy: str = "skip",
    import_descriptions: bool = True,
) -> SyllabusBulkImportResponse:
    staged = stage_json_rows(rows)
    out = _execute_staged_syllabus_import(
        db,
        admin,
        subject_id,
        staged,
        dry_run=False,
        policy=policy,
        duplicate_strategy=duplicate_strategy,
        import_descriptions=import_descriptions,
    )
    return out["import_result"]


def execute_syllabus_file_import(
    db: Session,
    admin: Admin,
    subject_id: uuid.UUID,
    filename: str,
    content: bytes,
    *,
    policy: str = "import_valid",
    duplicate_strategy: str = "skip",
    import_descriptions: bool = True,
) -> SyllabusBulkImportResponse:
    staged, fatal_errors = parse_syllabus_upload_to_stage(filename, content)
    if fatal_errors and not staged:
        subject = db.query(Subject).filter(Subject.id == subject_id, Subject.status != "archived").first()
        if not subject:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subject not found.")
        return SyllabusBulkImportResponse(
            success=False,
            subject_id=subject.id,
            subject_code=subject.subject_code,
            subject_name=subject.subject_name,
            total_rows_processed=len(fatal_errors),
            units_created=0,
            units_reused=0,
            chapters_created=0,
            chapters_reused=0,
            topics_created=0,
            topics_skipped=0,
            errors=fatal_errors,
        )

    out = _execute_staged_syllabus_import(
        db,
        admin,
        subject_id,
        staged,
        dry_run=False,
        policy=policy,
        duplicate_strategy=duplicate_strategy,
        import_descriptions=import_descriptions,
        file_name=filename,
    )
    return out["import_result"]
