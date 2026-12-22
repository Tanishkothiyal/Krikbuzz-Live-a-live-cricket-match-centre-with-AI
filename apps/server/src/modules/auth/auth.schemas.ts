import { z } from 'zod';

export const signupSchema = z
  .object({
    email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
    username: z
      .string()
      .trim()
      .min(3, 'Username must be 3–20 characters.')
      .max(20, 'Username must be 3–20 characters.')
      .regex(/^[a-zA-Z0-9_]+$/, 'Username can only contain letters, numbers and underscores.')
      .optional(),
    name: z
      .string()
      .trim()
      .min(1, 'Name is required.')
      .max(50, 'Name must be 50 characters or fewer.')
      .optional(),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters.')
      .max(72, 'Password must be at most 72 characters.'),
  })
  .refine((value) => Boolean(value.username ?? value.name), {
    message: 'Name is required.',
    path: ['name'],
  });

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required.').max(254),
  password: z.string().min(1, 'Password is required.').max(72),
});
