import { GetSubscriptionInfoByShortUuidCommand } from '@remnawave/backend-contract'

type Subscription = GetSubscriptionInfoByShortUuidCommand.Response['response']

interface ICombinedSubscriptionStatus {
    activeDaysLeft: number
    effectiveExpiresAt: Subscription['user']['expiresAt']
    isActive: boolean
}

export const getCombinedSubscriptionStatus = (
    subscription: Subscription,
    subscriptionUnlimited: Subscription | null
): ICombinedSubscriptionStatus => {
    const users = [subscription.user, subscriptionUnlimited?.user]
    const activeUsers = users.filter(
        (user): user is Subscription['user'] => user?.userStatus === 'ACTIVE'
    )
    const effectiveUser = activeUsers.reduce(
        (latestUser, user) =>
            new Date(user.expiresAt).getTime() > new Date(latestUser.expiresAt).getTime()
                ? user
                : latestUser,
        activeUsers[0] ?? subscription.user
    )

    return {
        activeDaysLeft: effectiveUser.daysLeft,
        effectiveExpiresAt: effectiveUser.expiresAt,
        isActive: activeUsers.length > 0
    }
}
