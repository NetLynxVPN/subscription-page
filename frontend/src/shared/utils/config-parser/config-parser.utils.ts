import {
    TSubscriptionPageLanguageCode,
    TSubscriptionPageLocalizedText,
    TSubscriptionPageRawConfig
} from '@remnawave/subscription-page-types'
import dayjs from 'dayjs'

export function getIconFromLibrary(iconKey: string, svgLibrary: Record<string, string>) {
    return svgLibrary[iconKey]
}

export function getLocalizedText(
    textObj: TSubscriptionPageLocalizedText,
    lang: TSubscriptionPageLanguageCode
): string {
    if (!textObj) return ''
    return textObj[lang]
}

function joinWithoutRepeatedBoundary(
    left: string,
    right: string,
    locale: TSubscriptionPageLanguageCode
): string {
    const leftWords = left.match(/\S+/g) ?? []
    const rightWords = right.match(/\S+/g) ?? []
    let overlap = Math.min(leftWords.length, rightWords.length)

    while (
        overlap > 0 &&
        !leftWords
            .slice(-overlap)
            .every(
                (word, index) =>
                    word.localeCompare(rightWords[index], locale, { sensitivity: 'accent' }) === 0
            )
    ) {
        overlap -= 1
    }

    return [...leftWords, ...rightWords.slice(overlap)].join(' ')
}

export function getExpirationTextUtil(
    expireAt: Date | null | string,
    currentLang: TSubscriptionPageLanguageCode,
    baseTranslations: TSubscriptionPageRawConfig['baseTranslations']
): string {
    if (!expireAt) {
        return getLocalizedText(baseTranslations.unknown, currentLang)
    }

    const expiration = dayjs(expireAt).locale(currentLang)
    const now = dayjs()

    if (expiration.isBefore(now)) {
        return `${getLocalizedText(baseTranslations.expired, currentLang)} ${expiration.fromNow(false)}`
    }

    if (expiration.year() === 2099) {
        return getLocalizedText(baseTranslations.indefinitely, currentLang)
    }

    return joinWithoutRepeatedBoundary(
        getLocalizedText(baseTranslations.expiresIn, currentLang),
        expiration.fromNow(false),
        currentLang
    )
}

export const formatDate = (
    dateStr: Date | string,
    currentLang: TSubscriptionPageLanguageCode,
    baseTranslations: TSubscriptionPageRawConfig['baseTranslations']
) => {
    if (dayjs(dateStr).year() === 2099) {
        return getLocalizedText(baseTranslations.indefinitely, currentLang)
    }
    if (currentLang === 'fa') {
        return Intl.DateTimeFormat('fa-IR', {
            year: 'numeric',
            month: 'short',
            day: '2-digit',
            hour: undefined,
            minute: undefined
        }).format(new Date(dateStr))
    }
    return dayjs(dateStr).locale(currentLang).format('DD MMMM, YYYY')
}
