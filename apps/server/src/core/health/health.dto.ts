import { ApiProperty, ApiSchema } from '@nestjs/swagger';

@ApiSchema({ name: 'Health' })
export class HealthDto {
  @ApiProperty({ enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({ enum: ['up'] })
  database!: 'up';
}

@ApiSchema({ name: 'HealthDown' })
export class HealthDownDto {
  @ApiProperty({ enum: ['error'] })
  status!: 'error';

  @ApiProperty({ enum: ['down'] })
  database!: 'down';
}
