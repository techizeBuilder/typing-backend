import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';

const NOW = new Date('2026-12-22T10:00:00Z');
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60000);
const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const single = (extra: any = {}) => ({ id: 's', role: 'Student', status: 'Active', login_type: 'Single', session_version: 0, ...extra });

function auth() {
  const updates: any[] = [];
  const svc = new AuthService({ update: async (_id: string, d: any) => updates.push(d) } as any, {} as any);
  return { svc, updates };
}

describe('Single Device login', () => {
  it('binds the first device', async () => {
    const { svc, updates } = auth();
    await expect(svc.checkDevice(single(), A, 'Chrome · Windows', NOW)).resolves.toBe(A);
    expect(updates[0]).toMatchObject({ device_id: A, device_last_seen: NOW });
  });
  it('lets the registered device log in again the next day without logging out', async () => {
    const { svc, updates } = auth();
    await expect(svc.checkDevice(single({ device_id: A, device_bound_at: minsAgo(60 * 20) }), A, '', NOW)).resolves.toBe(A);
    expect(updates[0]).toEqual({ device_last_seen: NOW });
  });
  it('refuses another device while the registered one is in use', async () => {
    const { svc, updates } = auth();
    const p = svc.checkDevice(single({ device_id: A, device_bound_at: minsAgo(120), device_last_seen: minsAgo(5) }), B, '', NOW);
    await expect(p).rejects.toThrow(UnauthorizedException);
    await expect(p).rejects.toThrow(/try again in 25 minutes/);
    expect(updates).toHaveLength(0);
  });
  it('lets another device take over once the registered one is idle (e.g. next day, never logged out)', async () => {
    const { svc, updates } = auth();
    await expect(svc.checkDevice(single({ device_id: A, device_bound_at: minsAgo(60 * 15), device_last_seen: minsAgo(60 * 14) }), B, 'Safari · iOS', NOW)).resolves.toBe(B);
    expect(updates[0]).toMatchObject({ device_id: B, device_info: 'Safari · iOS', device_last_seen: NOW });
  });
  it('uses the login time when the device has no recorded activity', async () => {
    const { svc } = auth();
    await expect(svc.checkDevice(single({ device_id: A, device_bound_at: minsAgo(10) }), B, '', NOW)).rejects.toThrow(/20 minutes/);
    await expect(svc.checkDevice(single({ device_id: A, device_bound_at: minsAgo(31) }), B, '', NOW)).resolves.toBe(B);
  });
  it('leaves Multiple-device students and staff alone', async () => {
    const { svc } = auth();
    await expect(svc.checkDevice(single({ login_type: 'Multiple', device_id: A, device_last_seen: NOW }), B, '', NOW)).resolves.toBeNull();
    await expect(svc.checkDevice({ role: 'Admin', login_type: 'Single' }, undefined, '', NOW)).resolves.toBeNull();
  });
});

describe('Single Device sessions', () => {
  const req = { method: 'GET', route: { path: '/api/exams' } };
  it('records activity of the registered device and ends sessions of a replaced one', async () => {
    const touched: any[] = [];
    const user = single({ device_id: A, device_last_seen: minsAgo(10) });
    const s = new JwtStrategy({ findByIdRaw: async () => user, touchDevice: async (...a: any[]) => touched.push(a) } as any);
    await expect(s.validate(req, { sub: 's', did: A })).resolves.toMatchObject({ userId: 's' });
    expect(touched).toEqual([['s', A]]);
    await expect(s.validate(req, { sub: 's', did: B })).rejects.toThrow(/another device/);
  });
});
