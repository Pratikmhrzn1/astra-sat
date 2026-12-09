import { Router } from 'express';
import { wrapAsync } from '../../core/http/async-handler';
import { sessionUserId, requireSession, requireAccountRole } from '../../core/http/middleware/auth';
import { requireBalance } from '../billing';
import { validatedBody, checkBody } from '../../core/http/middleware/validate';
import * as chat from './chat.service';
import * as practice from './practice.service';
import * as topic from './topic.service';
import {
  chatRules,
  confirmAnswerRules,
  topicAssessmentRules,
  type ChatPayload,
  type ConfirmAnswerPayload,
  type TopicAssessmentPayload,
} from './practice.schemas';

/** Practice support around an exam: per-question confirm, topic exams and the tutor chat. */

export const drillsStudentRoutes = Router();

drillsStudentRoutes.use(requireSession, requireAccountRole(['student']));

/** Practice confirm: grades the answer and returns the AI feedback. Needs wallet balance. */
drillsStudentRoutes.post(
  '/exams/:examId/questions/:questionId/confirm',
  requireBalance,
  checkBody(confirmAnswerRules),
  wrapAsync(async (req, res) => {
    const studentId = sessionUserId(req);
    const result = await practice.acknowledgeAnswer(
      studentId,
      req.params.examId,
      req.params.questionId,
      validatedBody<ConfirmAnswerPayload>(req),
    );

    res.json(result);
  }),
);

// ── Topic practice ───────────────────────────────────────────────────────────

/** An exam drawn across every published set for one domain or skill. */
drillsStudentRoutes.post(
  '/exams/topic',
  requireBalance,
  checkBody(topicAssessmentRules),
  wrapAsync(async (req, res) => {
    const result = await topic.openTopicAssessment(sessionUserId(req), validatedBody<TopicAssessmentPayload>(req));
    res.status(201).json(result);
  }),
);

// ── Tutor chat ───────────────────────────────────────────────────────────────

drillsStudentRoutes.post(
  '/chat',
  requireBalance,
  checkBody(chatRules),
  wrapAsync(async (req, res) => {
    res.json(await chat.dispatchMessage(sessionUserId(req), validatedBody<ChatPayload>(req)));
  }),
);

drillsStudentRoutes.get(
  '/chat/:sessionId/messages',
  wrapAsync(async (req, res) => {
    res.json(await chat.collectMessages(sessionUserId(req), req.params.sessionId));
  }),
);
