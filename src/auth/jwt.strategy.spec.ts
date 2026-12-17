import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';

const strategy = (user: any) => new JwtStrategy({ findByIdRaw: async () => user } as any);
const student = (extra: any = {}) => ({ id: 's', user_id: 's', role: 'Student', status: 'Active', session_version: 0, ...extra });
const req = (method: string, path: string) => ({ method, route: { path } });
const call = (user: any, method = 'GET', path = '/api/exams', payload: any = { sub: 's' }) => strategy(user).validate(req(method, path), payload);

describe('JwtStrategy', () => {
  const expired = student({ validity_end: '2020-01-01' });

  it('lets an expired student see and buy plans, and log out', async () => {
    for (const [m, p] of [['GET', '/api/plans/mine'], ['POST', '/api/plans/:id/request'], ['POST', '/api/plans/requests/:id/cancel'], ['POST', '/api/auth/logout']]) {
      await expect(call(expired, m, p)).resolves.toMatchObject({ userId: 's' });
    }
  });
  it('refuses an expired student everything else', async () => {
    for (const [m, p] of [['GET', '/api/users/profile'], ['GET', '/api/chapters'], ['POST', '/api/results'], ['POST', '/api/plans/mine'], ['GET', '/api/plans/subscriptions/all']]) {
      await expect(call(expired, m, p)).rejects.toThrow(ForbiddenException);
    }
  });
  it('still blocks a student an admin made inactive, plan page included', async () => {
    await expect(call(student({ status: 'Inactive', validity_end: '2020-01-01' }), 'GET', '/api/plans/mine')).rejects.toThrow(UnauthorizedException);
  });
  it('does not restrict a student with running or no validity', async () => {
    await expect(call(student({ validity_end: '2999-01-01' }))).resolves.toBeDefined();
    await expect(call(student())).resolves.toBeDefined();
  });
  it('rejects a token from before a log-out-everywhere', async () => {
    await expect(call(student({ session_version: 1 }))).rejects.toThrow(UnauthorizedException);
  });
});
