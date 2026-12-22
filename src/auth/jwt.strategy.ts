import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { UsersService } from '../users/users.service';
import { getJwtSecret } from './jwt-secret';
import { validityEnded } from '../common/zoned-time';

// All a student whose validity has ended may still do: see and buy plans, and
// log out. Every other logged-in request is refused.
const EXPIRED_MAY = new Set([
  'GET /api/plans/mine',
  'POST /api/plans/:id/request',
  'POST /api/plans/requests/:id/cancel',
  'POST /api/auth/logout',
]);
export const PLAN_EXPIRED = 'PLAN_EXPIRED';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private usersService: UsersService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getJwtSecret(),
      passReqToCallback: true,
    });
  }

  async validate(req: any, payload: any) {
    const user = await this.usersService.findByIdRaw(payload.sub);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    // Students must be Active; staff are blocked once deactivated.
    if (user.role === 'Student' ? user.status !== 'Active' : user.status === 'Inactive') {
      throw new UnauthorizedException('Your account is inactive. Please contact the administrator.');
    }
    // Signed out from all devices since this token was issued.
    if ((payload.sv || 0) !== (user.session_version || 0)) {
      throw new UnauthorizedException();
    }
    if (user.role === 'Student' && validityEnded(user.validity_end) && !EXPIRED_MAY.has(`${req.method} ${req.route?.path}`)) {
      throw new ForbiddenException({ statusCode: 403, code: PLAN_EXPIRED, message: 'Your plan has expired. Please renew it to continue.' });
    }
    // Single-device students: a session from any device other than the
    // registered one ends (e.g. after an admin reset and a login elsewhere).
    if (user.role === 'Student' && user.login_type === 'Single' && user.device_id) {
      if (payload.did !== user.device_id) {
        throw new UnauthorizedException('This account is now registered on another device. Please log in again.');
      }
      // Keeps the device marked "in use" (written at most once a minute).
      const last = user.device_last_seen ? new Date(user.device_last_seen).getTime() : 0;
      if (Date.now() - last > 60_000) this.usersService.touchDevice?.(user.id, user.device_id)?.catch(() => {});
    }
    // Role and permissions come from the database, not the token, so a role
    // change or a deactivation takes effect on the next request.
    return { userId: user.id, username: user.user_id, role: user.role, permissions: user.permissions || [] };
  }
}
