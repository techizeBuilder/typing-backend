import { ConflictException, Injectable, OnModuleInit, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User, UserRole, UserStatus } from '../entities/user.entity';
import * as bcrypt from 'bcrypt';
import { validityEnded } from '../common/zoned-time';

const NEW_STUDENT_TESTS_LIMIT = 5;

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
  ) {}

  async onModuleInit() {
    // Run this migration as a background task so it never blocks NestJS startup.
    // Awaiting ALTER TABLE inside onModuleInit prevents app.listen() from being
    // called if the users table has an active lock (e.g. after a server restart
    // with in-flight queries), which causes all frontend requests to fail with
    // "Network Error". setImmediate defers to the next event loop tick so the
    // HTTP server starts immediately while the migration runs in parallel.
    setImmediate(async () => {
      try {
        await this.usersRepository.query(
          `ALTER TABLE users ALTER COLUMN category TYPE varchar(500) USING category::text`,
        );
      } catch {
        // Already varchar, lock timeout, or migration already applied — safe to ignore.
      }
    });
  }

  private applyDynamicStatus(user: User | null): User | null {
    if (!user) return user;
    if (user.status === UserStatus.ACTIVE && validityEnded(user.validity_end)) {
      user.status = UserStatus.INACTIVE;
    }
    return user;
  }

  async findAll(): Promise<User[]> {
    const users = await this.usersRepository.find();
    return users.map(u => this.applyDynamicStatus(u) as User);
  }

  async findOne(identifier: string): Promise<User | null> {
    // Try to find by user_id first, then by phone
    let user = await this.usersRepository.findOneBy({ user_id: identifier });
    if (!user) {
      user = await this.usersRepository.findOneBy({ phone: identifier });
    }
    return this.applyDynamicStatus(user);
  }

  /**
   * Same lookup as findOne(), but returns the *real* DB status instead of the
   * dynamically-computed one. Used by auth so an expired premium/validity period
   * (which findOne()/applyDynamicStatus would report as "Inactive") is never
   * confused with an admin-disabled account when deciding whether login is
   * allowed — see AuthService.validateUser().
   */
  async findOneRaw(identifier: string): Promise<User | null> {
    let user = await this.usersRepository.findOneBy({ user_id: identifier });
    if (!user) {
      user = await this.usersRepository.findOneBy({ phone: identifier });
    }
    return user;
  }

  async findById(id: string): Promise<User | null> {
    const user = await this.usersRepository.findOneBy({ id });
    return this.applyDynamicStatus(user);
  }

  async create(userData: Partial<User>): Promise<User> {
    try {
      const user = this.usersRepository.create(userData);
      // New students start with 5 pre-load and 5 steno tests unless a number is given.
      if (!user.role || user.role === UserRole.STUDENT) {
        user.preload_tests_limit ??= NEW_STUDENT_TESTS_LIMIT;
        user.steno_tests_limit ??= NEW_STUDENT_TESTS_LIMIT;
      }
      return await this.usersRepository.save(user);
    } catch (err) {
      // Surface a meaningful message instead of a raw 500 so the admin UI can
      // explain *why* (e.g. duplicate phone/user_id, missing required field).
      const detail = err?.message || String(err);
      if (err?.code === '23505') {
        // Postgres unique_violation — phone or user_id already exists.
        throw new ConflictException('A user with this phone number or login ID already exists.');
      }
      throw new InternalServerErrorException(`Create failed: ${detail}`);
    }
  }

  async update(id: string, userData: Partial<User>): Promise<any> {
    // A blank password means "keep the current one" — never store an empty hash,
    // which would lock the account out.
    if (userData.password_hash !== undefined && !String(userData.password_hash ?? '').trim()) delete userData.password_hash;
    if (userData.password_hash) {
      userData.password_hash = await bcrypt.hash(userData.password_hash, 10);
    }
    try {
      return await this.usersRepository.update(id, userData);
    } catch (err) {
      if (err?.code === '23505') throw new ConflictException('A user with this phone number or login ID already exists.');
      const detail = err?.message || String(err);
      throw new InternalServerErrorException(`Update failed: ${detail}`);
    }
  }

  async remove(id: string): Promise<{ deleted: boolean }> {
    const user = await this.usersRepository.findOneBy({ id });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    try {
      // Remove the student's results first so the foreign-key constraint on the
      // results table doesn't block the account deletion.
      await this.usersRepository.query(`DELETE FROM results WHERE student_id = $1`, [id]);
      await this.usersRepository.delete(id);
      return { deleted: true };
    } catch (err) {
      const detail = err?.message || String(err);
      throw new InternalServerErrorException(`Delete failed: ${detail}`);
    }
  }
}
