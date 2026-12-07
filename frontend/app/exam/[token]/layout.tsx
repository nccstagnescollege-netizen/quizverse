'use client';

import React from 'react';
import { PersistentExamProctoringHost } from '@/components/exam/PersistentExamProctoringHost';

export default function ExamTokenLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {children}
      <PersistentExamProctoringHost />
    </>
  );
}
