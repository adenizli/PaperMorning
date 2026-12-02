import { Injectable, NotFoundException } from '@nestjs/common';
import { findTopic } from '../../../common/topic/topic-catalog';
import { AppConfig } from '../../../config/app.config';
import { AccountService, PreferenceService } from '../../account';
import {
  ResearchQueryService,
  ResearchRunStage,
  ResearchRunStatus,
  ResearchService,
} from '../../research';
import type { StudioRunDto, StudioState } from '../controller/dto/studio.dto';
import { IssueStatus } from '../model/issue.model';
import { PublicationRunStatus, PublicationStage } from '../model/publication-run.model';
import { PublicationRunRepositoryService } from '../repository/publication-run-repository.service';
import { IssueService } from './issue.service';

const publicationStep = {
  [PublicationStage.SELECTING]: 0,
  [PublicationStage.WRITING]: 3,
  [PublicationStage.OUTLOOK]: 4,
  [PublicationStage.RENDERING]: 5,
  [PublicationStage.READY]: 5,
};
const researchStep = {
  [ResearchRunStage.DISCOVERY]: 0,
  [ResearchRunStage.SCREENING]: 1,
  [ResearchRunStage.ANALYSIS]: 2,
  [ResearchRunStage.DONE]: 2,
};

@Injectable()
export class StudioService {
  constructor(
    private readonly config: AppConfig,
    private readonly accounts: AccountService,
    private readonly preferences: PreferenceService,
    private readonly runs: PublicationRunRepositoryService,
    private readonly issues: IssueService,
    private readonly research: ResearchService,
    private readonly researchQuery: ResearchQueryService,
  ) {}

  async observe(userId: string): Promise<StudioRunDto> {
    const owner = this.config.publication.studioUsername;
    if (!owner || (await this.accounts.getById(userId))?.username !== owner) {
      throw new NotFoundException();
    }

    const run = await this.runs.findLatestForUser(userId);
    if (!run) {
      return {
        status: 'IDLE',
        date: null,
        currentStep: 0,
        updatedAt: null,
        research: [],
        discoveredTitle: null,
        selected: null,
        written: null,
        outlook: null,
        issueId: null,
      };
    }

    const topicKeys =
      run.checkpoint.researchTopicKeys ??
      (run.checkpoint.selection
        ? [...new Set(run.checkpoint.selection.map((article) => article.topicKey))]
        : (await this.preferences.getForUser(userId)).topics.map((topic) => topic.topicKey));
    const [jobs, issue] = await Promise.all([
      this.research.observeDailyRuns(topicKeys, run.issueDate),
      this.issues.findByUserDate(userId, run.issueDate),
    ]);
    const active = jobs.find((job) => job.status === ResearchRunStatus.RUNNING);
    const observed = active ?? jobs.at(-1);
    const sample = await this.researchQuery.observedResearch(
      observed?.discoveredVersionIds[0],
      observed?.candidateVersionIds.slice(0, 12) ?? [],
    );
    const ready = issue?.status === IssueStatus.READY;
    const status: StudioState =
      ready || run.status === PublicationRunStatus.COMPLETED
        ? 'READY'
        : run.status === PublicationRunStatus.RUNNING &&
            (!run.leaseExpiresAt || run.leaseExpiresAt.getTime() <= Date.now())
          ? 'INTERRUPTED'
          : run.status;

    return {
      status,
      date: run.issueDate,
      currentStep:
        status === 'READY'
          ? 5
          : run.stage === PublicationStage.SELECTING && observed
            ? researchStep[observed.stage]
            : publicationStep[run.stage],
      updatedAt: new Date(
        Math.max(run.updatedAt.getTime(), ...jobs.map((job) => job.updatedAt.getTime())),
      ).toISOString(),
      research: jobs.map(({ topicKey, stage, status, counts }) => ({
        topic: findTopic(topicKey)?.labelTr ?? topicKey,
        stage,
        status,
        discovered: counts.discovered,
        screened: counts.screened,
        accepted: counts.accepted,
        analyzed: counts.analyzed,
        reused: counts.reused,
      })),
      discoveredTitle: sample.discoveredTitle,
      ...(sample.analysis ? { analysis: sample.analysis } : {}),
      selected: run.checkpoint.selection?.length ?? issue?.content.articles.length ?? null,
      written: run.checkpoint.variantIds
        ? Object.keys(run.checkpoint.variantIds).length
        : (issue?.content.articles.length ?? null),
      outlook:
        run.checkpoint.outlook?.synthesis.statement ??
        issue?.content.outlook.synthesis.statement ??
        null,
      issueId: ready ? issue.id : null,
    };
  }
}
