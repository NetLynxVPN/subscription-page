import { GetSubscriptionInfoByShortUuidCommand } from '@remnawave/backend-contract'

type Subscription = GetSubscriptionInfoByShortUuidCommand.Response['response']

interface ICombinedSubscriptionStatus {
    activeDaysLeft: number
    isActive: boolean
}

export const getCombinedSubscriptionStatus = (
    subscription: Subscription,
    subscriptionUnlimited: Subscription | null
): ICombinedSubscriptionStatus => {
    const users = [subscription.user, subscriptionUnlimited?.user]
    const activeDays = users.flatMap((user) =>
        user?.userStatus === 'ACTIVE' ? [user.daysLeft] : []
    )

    return {
        activeDaysLeft:
            activeDays.length > 0 ? Math.max(...activeDays) : subscription.user.daysLeft,
        isActive: activeDays.length > 0
    }
}
