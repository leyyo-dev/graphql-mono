import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphql-federation', () => import('@leyyo/graphql-federation'));
