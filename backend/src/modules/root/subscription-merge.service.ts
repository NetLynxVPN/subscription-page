import { Injectable, Logger } from '@nestjs/common';

import { TRequestTemplateTypeKeys } from '@remnawave/backend-contract';

import { mergeSubscriptionBody } from '@common/helpers/subscription-format-merge.helper';
import { TypedConfigService } from '@common/config/app-config';
import { AxiosService } from '@common/axios/axios.service';

type TSubscriptionFetchResult = NonNullable<Awaited<ReturnType<AxiosService['getSubscription']>>>;

interface IMergeSubscriptionParams {
    clientIp: string;
    mainShortUuid: string;
    requestHeaders: NodeJS.Dict<string | string[]>;
    withClientType: boolean;
    clientType?: TRequestTemplateTypeKeys;
    mainResponse: TSubscriptionFetchResult;
}

interface ICacheEntry {
    companionShortUuid: string | null;
    expiresAt: number;
}

/**
 * Merges a companion "unlimited" account's nodes into the primary user's subscription, so VPN
 * client apps see a single combined node list while the traffic limit/usage shown to the client
 * still comes from the primary account. See lib/addsub.php in
 * https://github.com/Mrvibecodic/remnawave-subscription-middleware for the original design this
 * was ported from.
 */
@Injectable()
export class SubscriptionMergeService {
    private readonly logger = new Logger(SubscriptionMergeService.name);

    private readonly enabled: boolean;
    private readonly usernameSuffix: string;
    private readonly label: string;
    private readonly companionFirst: boolean;
    private readonly cacheTtlMs: number;
    private readonly xrayJsonMergeEnabled: boolean;

    private readonly resolutionCache = new Map<string, ICacheEntry>();

    constructor(
        private readonly configService: TypedConfigService,
        private readonly axiosService: AxiosService,
    ) {
        this.enabled = this.configService.getOrThrow('SUBSCRIPTION_MERGE_ENABLED');
        this.usernameSuffix = this.configService.getOrThrow('SUBSCRIPTION_MERGE_USERNAME_SUFFIX');
        this.label = this.configService.get('SUBSCRIPTION_MERGE_LABEL') ?? '';
        this.companionFirst = this.configService.getOrThrow(
            'SUBSCRIPTION_MERGE_COMPANION_FIRST',
        );
        this.cacheTtlMs =
            this.configService.getOrThrow('SUBSCRIPTION_MERGE_CACHE_TTL_SEC') * 1000;
        this.xrayJsonMergeEnabled = this.configService.getOrThrow(
            'SUBSCRIPTION_MERGE_XRAY_JSON_ENABLED',
        );

        if (this.enabled) {
            this.logger.log(
                `Subscription merge is enabled. Companion username suffix: "${this.usernameSuffix}". Companion nodes first: ${this.companionFirst}`,
            );
        }
    }

    public isEnabled(): boolean {
        return this.enabled;
    }

    public async mergeSubscription(params: IMergeSubscriptionParams): Promise<void> {
        if (!this.enabled) return;

        try {
            const companionShortUuid = await this.resolveCompanionShortUuid(
                params.clientIp,
                params.mainShortUuid,
            );

            if (!companionShortUuid) return;

            const companionSubscription = await this.axiosService.getSubscription(
                params.clientIp,
                companionShortUuid,
                params.requestHeaders,
                params.withClientType,
                params.clientType,
            );

            if (!companionSubscription) return;

            const { body, merged } = mergeSubscriptionBody(
                params.mainResponse.response,
                companionSubscription.response,
                params.clientType,
                this.label,
                this.xrayJsonMergeEnabled,
                this.companionFirst,
            );

            if (!merged) return;

            params.mainResponse.response = body;

            const headers = params.mainResponse.headers as unknown as Record<string, unknown>;
            delete headers['etag'];
            delete headers['last-modified'];
        } catch (error) {
            this.logger.error(`Error while merging subscription: ${error}`);
        }
    }

    private async resolveCompanionShortUuid(
        clientIp: string,
        mainShortUuid: string,
    ): Promise<string | null> {
        const cached = this.resolutionCache.get(mainShortUuid);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.companionShortUuid;
        }

        const resolved = await this.resolveCompanionShortUuidUncached(clientIp, mainShortUuid);

        this.resolutionCache.set(mainShortUuid, {
            companionShortUuid: resolved,
            expiresAt: Date.now() + this.cacheTtlMs,
        });

        return resolved;
    }

    private async resolveCompanionShortUuidUncached(
        clientIp: string,
        mainShortUuid: string,
    ): Promise<string | null> {
        const mainUser = await this.axiosService.getUserByShortUuid(clientIp, mainShortUuid);
        if (!mainUser.isOk || !mainUser.response) return null;

        const { username } = mainUser.response.response;
        // Guards against merging a companion account into itself if it were ever accessed directly.
        if (!username || username.endsWith(this.usernameSuffix)) return null;

        const companionUsername = `${username}${this.usernameSuffix}`;
        const companionUser = await this.axiosService.getUserByUsername(
            clientIp,
            companionUsername,
        );
        if (!companionUser.isOk || !companionUser.response) return null;

        const companionInfo = companionUser.response.response;

        if (companionInfo.status === 'DISABLED' || companionInfo.status === 'EXPIRED') {
            return null;
        }

        return companionInfo.shortUuid || null;
    }
}
