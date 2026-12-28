import { z } from 'zod';

// The editor's "astra-sat" file (astra-editor/packages/shared/src/sat/sat.ts is the original of this).

export const SAT_FORMAT = 'astra-sat';
const SUBJECTS = ['english', 'math'] as const;

const text = z.string().trim().min(1);
const optionalText = z
  .string()
  .nullish()
  .transform((v) => (v && v.trim() ? v : null));

export const questionSchema = z.object({
  id: z.string().uuid().optional(),
  passageIndex: z
    .number()
    .int()
    .min(0)
    .nullish()
    .transform((v) => v ?? null),
  questionType: z.enum(['multiple_choice', 'student_produced_response']),
  questionText: text,
  optionA: optionalText,
  optionB: optionalText,
  optionC: optionalText,
  optionD: optionalText,
  correctAnswer: z
    .enum(['a', 'b', 'c', 'd'])
    .nullish()
    .transform((v) => v ?? null),
  correctAnswerText: optionalText,
  explanation: optionalText,
  skillCode: z
    .string()
    .nullish()
    .transform((v) => v ?? null),
  difficulty: z
    .enum(['easy', 'medium', 'hard'])
    .nullish()
    .transform((v) => v ?? null),
  // a file key from the editor's library (the file goes up with the media step), or a web address
  imageUrl: optionalText,
});
export type FileQuestion = z.output<typeof questionSchema>;

export const passageSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().max(255).default(''),
  passageText: text,
});

export const setSchema = z.object({
  id: z.string().uuid().optional(),
  title: text.max(255),
  subject: z.enum(SUBJECTS),
  description: z.string().default(''),
  difficulty: z
    .enum(['low', 'medium', 'hard'])
    .nullish()
    .transform((v) => v ?? null),
  status: z.enum(['draft', 'published', 'archived']).default('published'),
  // The live-exam flag is not used here (Live Exam is not part of this platform)
  isLiveExam: z.boolean().optional(),
  passages: z.array(passageSchema).default([]),
  questions: z.array(questionSchema).default([]),
});
export type FileSet = z.output<typeof setSchema>;

export const fileSchema = z.object({
  format: z.literal(SAT_FORMAT),
  version: z.literal(1),
  sets: z.array(setSchema).max(2000),
  // Sets that are draft or archived in the editor: hidden from students if they are here
  unpublished: z.array(z.string().uuid()).max(10000).default([]),
}).refine((f) => f.sets.length > 0 || f.unpublished.length > 0, { message: 'has no sets', path: ['sets'] });
export type SatFile = z.output<typeof fileSchema>;
