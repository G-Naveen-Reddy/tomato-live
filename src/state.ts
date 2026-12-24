import type { Role } from './auth.js';

const rules: Record<string, Role[]> = {
  'PLACED>ACCEPTED': ['restaurant'],
  'ACCEPTED>READY': ['restaurant'],
  'READY>PICKED_UP': ['rider'],
  'PICKED_UP>DELIVERED': ['rider'],
  'PLACED>CANCELLED': ['customer', 'restaurant', 'admin'],
  'ACCEPTED>CANCELLED': ['restaurant', 'admin'],
  'READY>CANCELLED': ['admin'],
};

export function checkTransition(from: string, to: string, role: Role) {
  const allowed = rules[`${from}>${to}`];
  if (!allowed) return 'ILLEGAL';
  return allowed.includes(role) ? 'OK' : 'FORBIDDEN';
}