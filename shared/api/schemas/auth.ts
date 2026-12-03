import { z } from 'zod';

export const SignInSchema = z.object({
  email: z.string().trim().min(1, '请输入邮箱和密码。'),
  password: z.string().min(1, '请输入邮箱和密码。'),
});

export const SignUpSchema = z.object({
  email: z.string().trim().email('请填写有效邮箱。'),
  password: z.string().min(8, '请填写有效邮箱和至少 8 位密码。'),
  fullName: z.string().trim().optional(),
});

export const UpdatePasswordSchema = z.object({
  password: z.string().min(8, '密码至少需要 8 位。'),
});

export const ResetPasswordSchema = z.object({
  email: z.string().trim().min(1, '请输入邮箱。'),
  redirectTo: z.string().max(2048).optional(),
  codeChallenge: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
});

export const RecoveryExchangeSchema = z.object({
  code: z.string().min(1).max(1024),
  codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});

export type SignInInput = z.infer<typeof SignInSchema>;
export type SignUpInput = z.infer<typeof SignUpSchema>;
export type UpdatePasswordInput = z.infer<typeof UpdatePasswordSchema>;
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;
