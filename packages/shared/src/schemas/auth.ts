import { z } from 'zod';

export const UsernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(
    /^[a-zA-Z0-9_.-]+$/,
    'Username may only contain letters, numbers, underscores, periods, and hyphens',
  );

export const DisplayNameSchema = z
  .string()
  .trim()
  .min(1, 'Display name is required')
  .max(40, 'Display name must be at most 40 characters');

export const PasswordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password must be at most 128 characters');

export const InviteCodeSchema = z
  .string()
  .trim()
  .min(6, 'Invite code must be at least 6 characters')
  .max(64, 'Invite code must be at most 64 characters')
  .regex(/^[A-Za-z0-9_-]+$/, 'Invite code contains invalid characters');

/**
 * Pseudonymous signup payload — intentionally contains NO email or real-name fields.
 */
export const SignupRequestSchema = z.strictObject({
  inviteCode: InviteCodeSchema,
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  password: PasswordSchema,
});

export type SignupRequest = z.infer<typeof SignupRequestSchema>;

export const LoginRequestSchema = z.strictObject({
  username: UsernameSchema,
  password: z.string().min(1).max(128),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RefreshRequestSchema = z.strictObject({
  refreshToken: z.string().min(16).max(256),
});

export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const PasswordResetRequestSchema = z.strictObject({
  username: UsernameSchema,
  resetCode: z.string().trim().min(8).max(128),
  newPassword: PasswordSchema,
});

export type PasswordResetRequest = z.infer<typeof PasswordResetRequestSchema>;

export const CreateInviteCodeSchema = z.strictObject({
  label: z.string().trim().min(1).max(80).optional(),
  maxUses: z.number().int().min(1).max(500).default(1),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export type CreateInviteCodeRequest = z.infer<typeof CreateInviteCodeSchema>;

export const DeleteAccountRequestSchema = z.strictObject({
  password: z.string().min(1).max(128),
});

export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;
