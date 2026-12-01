import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { UserDto } from '../../domain/account/controller/dto/account.dto';

/** Login result. The browser keeps the token only in the HttpOnly session cookie. */
@ApiSchema({ name: 'LoginResponse' })
export class LoginResponseDto {
  @ApiProperty({ type: UserDto })
  user!: UserDto;

  @ApiProperty({ format: 'date-time', description: 'Session end (3 hours, never refreshed).' })
  expiresAt!: string;

  @ApiPropertyOptional({
    description:
      'Only for the desktop client (request header X-PaperMorning-Client: desktop): the token for Bearer transport.',
  })
  accessToken?: string;
}
