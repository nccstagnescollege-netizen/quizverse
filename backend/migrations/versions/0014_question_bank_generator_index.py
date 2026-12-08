"""Add a composite index for scoped quiz question selection.

Revision ID: 0014_question_bank_generator_index
Revises: 0013_mobile_device_security_phase24
Create Date: 2026-12-08 21:00:00.000000
"""
from alembic import op


revision = "0014_question_bank_generator_index"
down_revision = "0013_mobile_device_security_phase24"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index(
        "ix_questions_subject_status_difficulty_type",
        "questions",
        ["subject_id", "status", "difficulty", "question_type"],
        unique=False,
    )


def downgrade():
    op.drop_index("ix_questions_subject_status_difficulty_type", table_name="questions")
