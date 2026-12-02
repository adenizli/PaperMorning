import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../../common/http/authenticated-user';
import { ApiAuthenticated, ApiErrors } from '../../../common/http/openapi';
import { StudioService } from '../service/studio.service';
import { StudioRunDto } from './dto/studio.dto';

@ApiTags('studio')
@ApiAuthenticated()
@Controller('presentation')
export class StudioController {
  constructor(private readonly studio: StudioService) {}

  @ApiOperation({
    operationId: 'getStudioRun',
    summary: 'Observe the presenter’s own publication run',
  })
  @ApiOkResponse({ type: StudioRunDto })
  @ApiErrors(404)
  @Get('run')
  @Header('Cache-Control', 'private, no-store')
  observe(@CurrentUser() user: AuthenticatedUser): Promise<StudioRunDto> {
    return this.studio.observe(user.id);
  }
}
