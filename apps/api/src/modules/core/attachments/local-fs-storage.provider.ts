import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { StorageProvider } from './storage-provider.interface';

export const LOCAL_FS_BASE_DIR = Symbol('LOCAL_FS_BASE_DIR');

@Injectable()
export class LocalFsStorageProvider implements StorageProvider {
  readonly driver = 'LOCAL' as const;
  private readonly baseDir: string;

  constructor(
    @Optional() @Inject(LOCAL_FS_BASE_DIR) baseDir?: string,
  ) {
    this.baseDir = path.resolve(
      baseDir ?? process.env.STORAGE_LOCAL_DIR ?? './uploads',
    );
  }

  private resolveSafePath(key: string): string {
    const normalizedKey = key.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedKey || normalizedKey.includes('..') || normalizedKey.includes('\0')) {
      throw new BadRequestException('Invalid storage key');
    }
    const targetPath = path.resolve(this.baseDir, normalizedKey);
    const baseWithSep = this.baseDir.endsWith(path.sep)
      ? this.baseDir
      : `${this.baseDir}${path.sep}`;
    if (!targetPath.startsWith(baseWithSep)) {
      throw new BadRequestException('Storage key escapes configured root directory');
    }
    return targetPath;
  }

  async putObject(key: string, data: Buffer, _contentType: string): Promise<void> {
    const targetPath = this.resolveSafePath(key);
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.promises.writeFile(targetPath, data);
  }

  async getObjectStream(key: string): Promise<Readable> {
    const targetPath = this.resolveSafePath(key);
    try {
      await fs.promises.access(targetPath, fs.constants.R_OK);
    } catch {
      throw new NotFoundException('Stored attachment file not found');
    }
    return fs.createReadStream(targetPath);
  }

  async deleteObject(key: string): Promise<void> {
    const targetPath = this.resolveSafePath(key);
    await fs.promises.rm(targetPath, { force: true });
  }
}
