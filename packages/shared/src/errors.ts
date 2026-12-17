export interface AppErrorOptions {
  code?: string;
  statusCode?: number;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = 'APP_ERROR',
    statusCode = 500,
    options?: Pick<AppErrorOptions, 'details' | 'cause'>,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
    Object.setPrototypeOf(this, new.target.prototype);
    Error.captureStackTrace?.(this, new.target);
  }

  toJSON(): {
    code: string;
    message: string;
    statusCode: number;
    details?: Record<string, unknown>;
  } {
    return this.details !== undefined
      ? {
          code: this.code,
          message: this.message,
          statusCode: this.statusCode,
          details: this.details,
        }
      : {
          code: this.code,
          message: this.message,
          statusCode: this.statusCode,
        };
  }
}

export class ValidationError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super(message, options?.code ?? 'VALIDATION_ERROR', options?.statusCode ?? 400, options);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized', options?: AppErrorOptions) {
    super(message, options?.code ?? 'UNAUTHORIZED', options?.statusCode ?? 401, options);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', options?: AppErrorOptions) {
    super(message, options?.code ?? 'NOT_FOUND', options?.statusCode ?? 404, options);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super(message, options?.code ?? 'CONFLICT', options?.statusCode ?? 409, options);
  }
}

export class InsufficientCapError extends AppError {
  constructor(message = 'Sponsor budget cap exceeded', options?: AppErrorOptions) {
    super(message, options?.code ?? 'INSUFFICIENT_CAP', options?.statusCode ?? 409, options);
  }
}

export class ExpiredError extends AppError {
  constructor(message = 'Resource has expired', options?: AppErrorOptions) {
    super(message, options?.code ?? 'EXPIRED', options?.statusCode ?? 410, options);
  }
}

export class OfferDecryptionError extends AppError {
  constructor(message = 'Failed to authenticate or decrypt offer payload', options?: AppErrorOptions) {
    super(message, options?.code ?? 'OFFER_DECRYPTION_ERROR', options?.statusCode ?? 422, options);
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
