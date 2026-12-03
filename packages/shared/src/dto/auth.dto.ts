import { z } from 'zod';
import { uuidSchema } from './common.dto';

export const loginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(6).max(128),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(20).max(512),
});

export const switchBranchSchema = z.object({
  branchId: uuidSchema,
});

export type LoginDto = z.infer<typeof loginSchema>;
export type RefreshTokenDto = z.infer<typeof refreshTokenSchema>;
export type SwitchBranchDto = z.infer<typeof switchBranchSchema>;
