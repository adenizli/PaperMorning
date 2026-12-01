import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '../../common/http/authenticated-user';
import { DatabaseHealthService } from '../../service/persistence/database-health.service';
import { HealthDownDto, HealthDto } from './health.dto';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly databaseHealth: DatabaseHealthService) {}

  @ApiOperation({ operationId: 'getHealth', summary: 'Liveness and database connectivity' })
  @ApiOkResponse({ type: HealthDto })
  @ApiServiceUnavailableResponse({ type: HealthDownDto, description: 'Database unreachable.' })
  @Public()
  @Get()
  async check(): Promise<HealthDto> {
    if (!(await this.databaseHealth.isHealthy())) {
      throw new ServiceUnavailableException({ status: 'error', database: 'down' });
    }
    return { status: 'ok', database: 'up' };
  }
}
