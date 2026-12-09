import { pgEnum } from 'drizzle-orm/pg-core';

export const subjectChoices = pgEnum('subject', ['english', 'math']);

export const assessmentTypeChoices = pgEnum('exam_type', ['individual', 'mock_english', 'mock_math']);

export const assessmentStatusChoices = pgEnum('exam_status', ['in_progress', 'completed', 'abandoned']);

export const mockStatusChoices = pgEnum('mock_status', ['in_progress', 'completed']);

export const answerChoices = pgEnum('answer_choice', ['a', 'b', 'c', 'd']);

export const questionTypeChoices = pgEnum('question_type', ['multiple_choice', 'student_produced_response']);

export const itemDifficultyChoices = pgEnum('question_difficulty', ['easy', 'medium', 'hard']);

export const feedbackKindChoices = pgEnum('feedback_type', ['reasoning_checkpoint', 'grammar_diagnosis', 'trap_explainer', 'command_of_evidence', 'transitions_coach']);

export const narrativeStatusChoices = pgEnum('narrative_status', ['pending', 'complete', 'failed']);

export const chatRoleChoices = pgEnum('chat_role', ['user', 'assistant']);
