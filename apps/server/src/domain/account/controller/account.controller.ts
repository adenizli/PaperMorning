import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../../common/http/authenticated-user';
import { ApiAuthenticated } from '../../../common/http/openapi';
import { UserDto } from './dto/account.dto';
import type { UserModel } from '../model/user.model';
import { AccountService } from '../service/account.service';

@ApiTags('account')
@ApiAuthenticated()
@Controller()
export class AccountController {
  constructor(private readonly accounts: AccountService) {}

  @ApiOperation({ operationId: 'getMe', summary: 'The authenticated reader' })
  @ApiOkResponse({ type: UserDto })
  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser): Promise<UserModel> {
    const account = await this.accounts.getById(user.id);
    if (!account) throw new UnauthorizedException();
    return account;
  }
}
