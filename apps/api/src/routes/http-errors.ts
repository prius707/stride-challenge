import type { FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { StoreError } from '../db/store-types.js';

export function sendValidationError(reply: FastifyReply, error: ZodError): FastifyReply {
  return reply.code(400).send({
    error: 'VALIDATION_ERROR',
    message: 'Request payload failed validation',
    issues: error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
}

export function handleStoreError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ZodError) {
    return sendValidationError(reply, error);
  }

  if (error instanceof StoreError) {
    switch (error.code) {
      case 'INVALID_INVITE':
        return reply.code(400).send({ error: error.code, message: error.message });
      case 'USERNAME_TAKEN':
      case 'CONFLICT':
        return reply.code(409).send({ error: error.code, message: error.message });
      case 'NOT_FOUND':
        return reply.code(404).send({ error: error.code, message: error.message });
      case 'FORBIDDEN':
        return reply.code(403).send({ error: error.code, message: error.message });
      case 'CHALLENGE_FINALIZED':
        return reply.code(409).send({ error: error.code, message: error.message });
    }
  }

  throw error;
}
