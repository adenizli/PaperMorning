import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../../common/http/authenticated-user';
import { ApiAuthenticated, ApiErrors } from '../../../common/http/openapi';
import { UpdatePreferencesInput } from '../model/crud/update-preferences.input';
import { DAILY_DELIVERY_LOCAL_TIME } from '../model/reader-preference.model';
import type { ReaderProfileModel } from '../model/reader-profile.model';
import { PreferenceService } from '../service/preference.service';
import { PreferencesResponseDto } from './dto/account.dto';

export type PreferencesResponse = ReaderProfileModel & { deliveryLocalTime: string };

@ApiTags('preferences')
@ApiAuthenticated()
@Controller('preferences')
export class PreferenceController {
  constructor(private readonly preferences: PreferenceService) {}

  @ApiOperation({ operationId: 'getPreferences', summary: "The reader's settings and topics" })
  @ApiOkResponse({ type: PreferencesResponseDto })
  @Get()
  async get(@CurrentUser() user: AuthenticatedUser): Promise<PreferencesResponse> {
    return {
      ...(await this.preferences.getForUser(user.id)),
      deliveryLocalTime: DAILY_DELIVERY_LOCAL_TIME,
    };
  }

  @ApiOperation({
    operationId: 'replacePreferences',
    summary: "Replace the reader's settings and topics (full replacement)",
  })
  @ApiOkResponse({ type: PreferencesResponseDto })
  @ApiErrors(400, 403)
  @Put()
  async replace(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: UpdatePreferencesInput,
  ): Promise<PreferencesResponse> {
    return {
      ...(await this.preferences.replaceForUser(user.id, input)),
      deliveryLocalTime: DAILY_DELIVERY_LOCAL_TIME,
    };
  }
}
