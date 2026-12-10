import { z } from 'zod';

export const uuidSchema = z.string().uuid('Invalid identifier format');

export const registerSchema = z.object({
  email: z.string().trim().email('Valid email required').max(255),
  name: z.string().trim().min(1, 'Name is required').max(120),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email required').max(255),
  password: z.string().min(1, 'Password is required').max(128),
});

export const createGroupSchema = z.object({
  name: z.string().trim().min(1, 'Group name is required').max(120),
  description: z.string().trim().max(500).optional(),
  autoAcceptHours: z.number().int().min(1).max(720).optional(),
});

export const addGuestSchema = z.object({
  displayName: z.string().trim().min(1, 'Guest name is required').max(120),
});

export const createInvitationSchema = z.object({
  guestMemberId: z.string().uuid().optional(),
  invitedEmail: z.string().trim().email().max(255).optional(),
  expiresInHours: z.number().int().min(1).max(720).optional(),
});
