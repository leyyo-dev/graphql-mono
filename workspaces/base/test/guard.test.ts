import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphql', () => import('@leyyo/graphql'));
