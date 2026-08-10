import { GetSubscriptionInfoByShortUuidCommand } from '@remnawave/backend-contract'
import { create } from 'zustand'

import { IActions, IState } from './interfaces'

const initialState: IState = {
    subscription: null,
    subscriptionUnlimited: null
}

export const useSubscriptionInfoStore = create<IActions & IState>()((set) => ({
    ...initialState,
    actions: {
        setSubscriptionInfo: (info: IState) => {
            set((state) => ({
                ...state,
                subscription: info.subscription,
                subscriptionUnlimited: info.subscriptionUnlimited,
            }))
        },
        getInitialState: () => {
            return initialState
        },
        resetState: async () => {
            set({ ...initialState })
        }
    }
}))

export const useSubscriptionInfoStoreActions = () =>
    useSubscriptionInfoStore((store) => store.actions)

export const useSubscriptionInfoStoreInfo = () => useSubscriptionInfoStore((state) => state)

export const useSubscription = (): GetSubscriptionInfoByShortUuidCommand.Response['response'] => {
    const subscription = useSubscriptionInfoStore((state) => state.subscription)
    if (!subscription) {
        throw new Error(
            'useSubscription must be used after subscription is loaded (after RootLayout gate)'
        )
    }
    return subscription
}
export const useSubscriptionUnlimited = (): GetSubscriptionInfoByShortUuidCommand.Response['response'] | null => {
    return useSubscriptionInfoStore((state) => state.subscriptionUnlimited)
}
