import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** The endpoint streams as many subscriptions as it may (`maxSubscriptions` of its mount). */
@ErrorDef(FQN, {
  message: 'The server streams {{maxSubscriptions}} subscriptions already; try again later',
})
export class SubscriptionLimitError extends TooManyRequestsError {}
