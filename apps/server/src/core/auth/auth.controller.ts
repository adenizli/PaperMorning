import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/http/authenticated-user';
import { ApiErrors } from '../../common/http/openapi';
import { UserDto } from '../../domain/account/controller/dto/account.dto';
import { RegisterUserDto } from '../../domain/account/model/crud/register-user.input';
import type { UserModel } from '../../domain/account/model/user.model';
import { AccountService } from '../../domain/account/service/account.service';
import { AuthService } from './auth.service';
import { LoginInput } from './login.input';
import { LoginResponseDto } from './login-response.dto';

const SET_SESSION_COOKIE = {
  'Set-Cookie': {
    description: 'The HttpOnly, SameSite session cookie (3 hours).',
    schema: { type: 'string' },
  },
};

export interface LoginResponse {
  user: UserModel;
  expiresAt: string;
  accessToken?: string;
}

/** Header a desktop (Electron) client sends to receive the token for Bearer transport. */
export const DESKTOP_CLIENT_HEADER = 'x-papermorning-client';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly accounts: AccountService,
  ) {}

  /** Exactly three fields; no verification email is ever sent. */
  @ApiOperation({
    operationId: 'registerUser',
    summary: 'Register with username, email and password (no verification email)',
  })
  @ApiCreatedResponse({ type: UserDto })
  @ApiErrors(400, 403, 409, 429)
  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('register')
  register(@Body() input: RegisterUserDto): Promise<UserModel> {
    return this.accounts.register(input);
  }

  @ApiOperation({
    operationId: 'login',
    summary: 'Log in; sets the session cookie (desktop clients also receive the token)',
  })
  @ApiHeader({
    name: DESKTOP_CLIENT_HEADER,
    required: false,
    description: 'Send "desktop" from the Electron client to receive accessToken.',
    schema: { type: 'string', enum: ['desktop'] },
  })
  @ApiOkResponse({ type: LoginResponseDto, headers: SET_SESSION_COOKIE })
  @ApiErrors(400, 401, 403, 429)
  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() input: LoginInput,
    @Headers(DESKTOP_CLIENT_HEADER) client: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    const credential = await this.auth.login(input.identifier, input.password);
    if (!credential) throw new UnauthorizedException('Invalid credentials');
    this.auth.setSessionCookie(response, credential);
    const body = { user: credential.user, expiresAt: credential.expiresAt.toISOString() };
    // Browsers keep the token only in the HttpOnly cookie; the desktop shell stores it itself.
    return client === 'desktop' ? { ...body, accessToken: credential.accessToken } : body;
  }

  @ApiOperation({ operationId: 'logout', summary: 'Log out (clears the session cookie)' })
  @ApiNoContentResponse({ description: 'Session cookie cleared.', headers: SET_SESSION_COOKIE })
  @Public()
  @ApiErrors(403)
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) response: Response): void {
    this.auth.clearSessionCookie(response);
  }
}
