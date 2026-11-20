import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  fieldGuard,
  defineLiteral,
  definePipe,
  defineValidator,
  defineView,
  DeveloperError,
  Email,
  Dto,
  Exclude,
  Expose,
  Field,
  generic,
  Input,
  Integer,
  Output,
  setFqn,
  variants,
  type AnyClass,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { HttpList, HttpPagination, PageQuery } from '@leyyo/common-http';
import { Deprecated, Description } from '@leyyo/doc';
import {
  graphql,
  GraphQLSchema,
  printSchema,
  specifiedDirectives,
  type GraphQLUnionType,
} from 'graphql';
import {
  GraphqlField,
  GraphqlInterface,
  GraphqlMutation,
  GraphqlName,
  GraphqlQuery,
  GraphqlResolver,
  GraphqlValueType,
  graphqlScalars,
  graphqlSdl,
  graphqlUnions,
  isGraphqlValueType,
  schemaBuilder,
} from '@leyyo/graphql';
import { MaxLength } from '@leyyo/rule-validator';

// samet-define:literal
const ITEMS = ['pending', 'in-progress', '2fa'] as const;
type OrderStatus = (typeof ITEMS)[number];
const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
defineLiteral(OrderStatusItems, 'shop.order.OrderStatus');

class CustomerDto {
  @Field('string') name!: string;
}
setFqn(CustomerDto, 'shop.order.CustomerDto');

class OrderDto {
  @Field('leyyo.core.Integer') id!: number;
  @Field('shop.order.OrderStatus') status!: OrderStatus;
  @Field('number | undefined') total?: number;
  @Field('date') createdAt!: Date;
  @Field('string[]') tags!: string[];
  @Field(CustomerDto) customer!: CustomerDto;
  @Field('Record<string, string>') meta!: Record<string, string>;
  @Exclude() @Field('string') secret!: string;
}
setFqn(OrderDto, 'shop.order.OrderDto');

class OrderFilterDto {
  @Field('shop.order.OrderStatus | undefined') status?: OrderStatus;
  @Field('leyyo.core.Integer') limit!: number;
}
setFqn(OrderFilterDto, 'shop.order.OrderFilterDto');

class SaveOrderDto {
  @Field(OrderDto) order!: OrderDto;
}
setFqn(SaveOrderDto, 'shop.order.SaveOrderDto');

@Dto({ params: ['T'] })
class PageDto<T> {
  @Field('T[]') items!: T[];
  @Field('leyyo.core.Integer') total!: number;
}
setFqn(PageDto, 'shop.common.PageDto');

@GraphqlResolver(OrderDto)
class OrderResolver {
  @GraphqlQuery()
  @Input(OrderFilterDto)
  @Output('shop.order.OrderDto[]')
  orders(): OrderDto[] {
    return [];
  }

  @GraphqlQuery()
  @Output(generic(PageDto, OrderDto))
  orderPage(): PageDto<OrderDto> {
    return { items: [], total: 0 };
  }

  @GraphqlMutation()
  @Input(SaveOrderDto)
  @Output('shop.order.OrderDto | undefined')
  saveOrder(): OrderDto | undefined {
    return undefined;
  }

  @GraphqlField()
  @Input('string')
  @Output('boolean')
  isLate(): boolean {
    return false;
  }
}

const sdl = printSchema(schemaBuilder.build([OrderResolver]));

/** The block of one type in the SDL, e.g. `type Order { ... }`. */
function block(head: string): string {
  const start = sdl.indexOf(`${head} {`);
  assert.ok(start >= 0, head);
  return sdl.slice(start, sdl.indexOf('}', start) + 1);
}

/**
 * The input type of `dto` in the SDL of a mutation that takes it, and the definitions of the
 * format scalars it names, as a schema prints them.
 */
function inputSdlOf(dto: AnyClass, requestFqn: string): string {
  class RequestDto {
    @Field(dto) value!: unknown;
  }
  setFqn(RequestDto, requestFqn);

  @GraphqlResolver()
  class RequestResolver {
    @GraphqlQuery() @Output('boolean') isOpen(): boolean {
      return true;
    }

    @GraphqlMutation() @Input(RequestDto) @Output('boolean') save(): boolean {
      return true;
    }
  }

  const text = printSchema(schemaBuilder.build([RequestResolver]));
  const start = text.indexOf(`input ${dto.name.replace(/Dto$/, '')}Input {`);
  const input = text.slice(start, text.indexOf('\n}', start) + 2);
  const scalars = [...input.matchAll(/: (\w+)!?$/gm)]
    .map((m) => m[1] ?? '')
    .filter((name) => text.includes(`scalar ${name} @specifiedBy`))
    .map((name) => {
      const at = text.indexOf(`scalar ${name}`);
      const from = text.lastIndexOf('"""', text.lastIndexOf('"""', at) - 1);
      const end = text.indexOf('\n', at);
      return text.slice(from, end === -1 ? undefined : end);
    });
  return [input, ...scalars].join('\n\n');
}

describe('[5.1] schema', () => {
  test('[5.1.1] makes Query and Mutation of the resolvers, arguments from the input fields', () => {
    assert.equal(
      block('type Query'),
      [
        'type Query {',
        '  orders(status: OrderStatus, limit: Float!): [Order!]',
        '  orderPage: OrderPage',
        '}',
      ].join('\n'),
    );
    assert.ok(block('type Mutation').includes('saveOrder(order: OrderInput!): Order\n'));
  });

  test('[5.1.2] names a DTO without Dto, as an input with Input', () => {
    assert.ok(block('type Order').includes('customer: Customer!'));
    assert.ok(block('input OrderInput').includes('customer: CustomerInput!'));
    assert.ok(block('input CustomerInput').includes('name: String!'));
  });

  test('[5.1.3] maps scalars, lists, nullability and records', () => {
    const order = block('type Order');
    for (const line of [
      'id: Float!',
      'status: OrderStatus!',
      'total: Float\n',
      'createdAt: DateTime!',
      'tags: [String!]!',
      'meta: JSON!',
    ]) {
      assert.ok(order.includes(line));
    }
    assert.ok(sdl.includes('scalar DateTime'));
    assert.ok(sdl.includes('scalar JSON'));
  });

  test('[5.1.4] makes literals enums with GraphQL names', () => {
    assert.equal(
      block('enum OrderStatus'),
      ['enum OrderStatus {', '  PENDING', '  IN_PROGRESS', '  _2FA', '}'].join('\n'),
    );
  });

  test('[5.1.5] leaves @Exclude fields out of output types, keeps them in input types', () => {
    assert.ok(!block('type Order').includes('secret'));
    assert.ok(block('input OrderInput').includes('secret: String!'));
  });

  test('[5.1.6] names a generic type after its arguments', () => {
    assert.ok(block('type OrderPage').includes('items: [Order!]!'));
  });

  test('[5.1.7] adds field resolvers to the type of their resolver, nullable like every resolver field', () => {
    assert.ok(block('type Order').includes('isLate(input: String!): Boolean\n'));
  });
  test('[5.1.8] makes an id of text or integer the ID scalar', () => {
    class KeyDto {
      @Field('leyyo.core.PlainText | leyyo.core.Integer') id!: string | number;
      @Field('string | leyyo.core.Integer | undefined') parentId?: string | number;
    }
    setFqn(KeyDto, 'shop.KeyDto');

    @GraphqlResolver()
    class KeyResolver {
      @GraphqlQuery() @Output(KeyDto) key(): undefined {
        return undefined;
      }
    }

    assert.ok(
      printSchema(schemaBuilder.build([KeyResolver])).includes(
        'type Key {\n  id: ID!\n  parentId: ID\n}',
      ),
    );
  });

  test('[5.1.9] publishes a literal of country codes with the codes as names, and the service starts', () => {
    // samet-define:literal
    const CountryItems = ['TR', 'US'] as const;
    defineLiteral(CountryItems, 'shop.Country');
    class AddressDto {
      @Field('shop.Country') country!: (typeof CountryItems)[number];
    }
    setFqn(AddressDto, 'shop.AddressDto');

    @GraphqlResolver()
    class AddressResolver {
      @GraphqlQuery() @Output(AddressDto) address(): undefined {
        return undefined;
      }
    }

    assert.ok(
      printSchema(schemaBuilder.build([AddressResolver])).includes('enum Country {\n  TR\n  US\n}'),
    );
  });

  test('[5.1.10] publishes values fixed outside the org with their own names, SET NULL as SET_NULL', () => {
    // samet-define:literal
    const OnDeleteItems = ['CASCADE', 'SET NULL', 'RESTRICT'] as const;
    defineLiteral(OnDeleteItems, 'shop.OnDelete');
    class RelationDto {
      @Field('shop.OnDelete') onDelete!: (typeof OnDeleteItems)[number];
    }
    setFqn(RelationDto, 'shop.RelationDto');

    @GraphqlResolver()
    class RelationResolver {
      @GraphqlQuery() @Output(RelationDto) relation(): undefined {
        return undefined;
      }
    }

    assert.ok(
      printSchema(schemaBuilder.build([RelationResolver])).includes(
        'enum OnDelete {\n  CASCADE\n  SET_NULL\n  RESTRICT\n}',
      ),
    );
  });
});

describe('[5.2] names', () => {
  test('[5.2.1] numbers a clashing name from 001 up, one counter per schema', () => {
    class ACustomerDto {
      @Field('string') a!: string;
    }
    setFqn(ACustomerDto, 'shop.a.CustomerDto');
    class BCustomerDto {
      @Field('string') b!: string;
    }
    setFqn(BCustomerDto, 'shop.b.CustomerDto');
    class AItemDto {
      @Field('string') a!: string;
    }
    setFqn(AItemDto, 'shop.a.ItemDto');
    class BItemDto {
      @Field('string') b!: string;
    }
    setFqn(BItemDto, 'shop.b.ItemDto');
    class CItemDto {
      @Field('string') c!: string;
    }
    setFqn(CItemDto, 'shop.c.ItemDto');

    @GraphqlResolver()
    class ClashResolver {
      @GraphqlQuery() @Output(ACustomerDto) a(): undefined {
        return undefined;
      }
      @GraphqlQuery() @Output(BCustomerDto) b(): undefined {
        return undefined;
      }
      @GraphqlQuery() @Output(AItemDto) c(): undefined {
        return undefined;
      }
      @GraphqlQuery() @Output(BItemDto) d(): undefined {
        return undefined;
      }
      @GraphqlQuery() @Output(CItemDto) e(): undefined {
        return undefined;
      }
    }

    const text = printSchema(schemaBuilder.build([ClashResolver]));
    assert.ok(
      text.includes(
        [
          'type Query {',
          '  a: Customer',
          '  b: Customer001',
          '  c: Item',
          '  d: Item002',
          '  e: Item003',
          '}',
        ].join('\n'),
      ),
    );
  });

  test('[5.2.2] names a generic with an unnamed argument Generics001', () => {
    @GraphqlResolver()
    class GenericResolver {
      @GraphqlQuery()
      @Output(generic(PageDto, 'string | boolean'))
      mixed(): undefined {
        return undefined;
      }
    }

    const text = printSchema(schemaBuilder.build([GenericResolver]));
    assert.ok(text.includes('mixed: Generics001\n'));
    assert.ok(text.includes('type Generics001 {\n  items: [JSON!]!'));
  });

  test('[5.2.3] numbers a type that takes a reserved name', () => {
    class QueryDto {
      @Field('string') q!: string;
    }
    setFqn(QueryDto, 'shop.QueryDto');

    @GraphqlResolver()
    class ReservedResolver {
      @GraphqlQuery() @Output(QueryDto) q(): undefined {
        return undefined;
      }
    }

    assert.ok(printSchema(schemaBuilder.build([ReservedResolver])).includes('q: Query001\n'));
  });
});

describe('[5.4] views and field access', () => {
  test('[5.4.1] makes fields the output pipeline may leave out nullable, the others not', () => {
    const NoteView = defineView('schema_test.NoteView', 'admin');
    class NoteDto {
      @Field('string') title!: string;
      @Expose(NoteView, 'admin') @Field('string') audit!: string;
      @Field('leyyo.core.Integer') salary!: number;
    }
    setFqn(NoteDto, 'schema_test.NoteDto');
    // A security package would answer from its field rules; here only salary may be hidden.
    fieldGuard.use({
      viewerOf: () => () => true,
      mayHide: (cls, field) => cls === NoteDto && field === 'salary',
    });

    @GraphqlResolver()
    class NoteResolver {
      @GraphqlQuery() @Output(NoteDto) note(): undefined {
        return undefined;
      }
    }

    const text = printSchema(schemaBuilder.build([NoteResolver]));
    fieldGuard.$testReset();
    assert.ok(
      text.includes(
        ['type Note {', '  title: String!', '  audit: String', '  salary: Float', '}'].join('\n'),
      ),
    );
  });
});

describe('[5.5] lists', () => {
  test('[5.5.1] serves a paged list of common-http, its paging arguments with their defaults', () => {
    @GraphqlResolver()
    class ListResolver {
      @GraphqlQuery()
      @Input(PageQuery)
      @Output(generic(HttpList, OrderDto))
      orderList(): undefined {
        return undefined;
      }
    }

    const text = printSchema(schemaBuilder.build([ListResolver]));
    // The paging fields carry their ranges, which fit 32 bits: they are Ints.
    assert.ok(
      text.includes(
        [
          '  orderList(',
          '    """Value 1 to 100"""',
          '    limit: Int! = 20',
          '',
          '    """Value 0 to 2147483647"""',
          '    offset: Int! = 0',
          '  ): OrderHttpList',
        ].join('\n'),
      ),
    );
    assert.ok(
      text.includes(
        ['type OrderHttpList {', '  items: [Order!]!', '  pagination: HttpPagination!', '}'].join(
          '\n',
        ),
      ),
    );
    assert.ok(
      text.includes(
        [
          'type HttpPagination {',
          '  """Value 0 to 2147483647"""',
          '  limit: Int',
          '',
          '  """Value 0 to 2147483647"""',
          '  offset: Int',
          '',
          '  """Value 0 to 2147483647"""',
          '  total: Int',
          '  more: Boolean',
        ].join('\n'),
      ),
    );
  });
});

describe('[5.6] rules and documents', () => {
  test('[5.6.1] shows the rules, descriptions and deprecations of the JSON Schema', () => {
    const Name = defineValidator({
      fqn: 'schema_test.Name',
      message: 'Must be a name',
      check: () => undefined,
      properties: { 'json-schema': () => ({ minLength: 3, maxLength: 50 }) },
    });

    @Description('A person who signs up')
    class SignUpDto {
      @Description('Shown to others') @Name() @Field('string') name!: string;
      @Email() @Field('string') email!: string;
      @Deprecated('Use email') @Field('string | undefined') login?: string;
    }
    setFqn(SignUpDto, 'schema_test.SignUpDto');

    class PersonDto {
      @Description('Shown to others') @Field('string') name!: string;
      @Deprecated() @Field('string | undefined') nick?: string;
    }
    setFqn(PersonDto, 'schema_test.PersonDto');

    @GraphqlResolver()
    class PersonResolver {
      @GraphqlQuery()
      @Description('The signed-in person')
      @Output(PersonDto)
      me(): undefined {
        return undefined;
      }

      @GraphqlMutation()
      @Input(SignUpDto)
      @Output(PersonDto)
      signUp(): undefined {
        return undefined;
      }
    }

    const schema = schemaBuilder.build([PersonResolver]);
    const text = printSchema(schema);
    assert.ok(text.includes('  """The signed-in person"""\n  me: Person'));
    assert.ok(text.includes('  """Shown to others"""\n  name: String!'));
    assert.ok(text.includes('nick: String @deprecated'));
    assert.ok(
      text.includes(
        '"""\n    Shown to others\n    \n    Length 3 to 50\n    """\n    name: String!',
      ),
    );
    assert.ok(text.includes('"""Format email"""\n    email: String!'));
    assert.ok(text.includes('login: String @deprecated(reason: "Use email")'));
    const args = schema.getMutationType()?.getFields()['signUp']?.args ?? [];
    testMatch.like(args.find((a) => a.name === 'name')?.extensions['jsonSchema'], {
      minLength: 3,
      maxLength: 50,
    });
  });
  test('[5.6.2] gives a field the type a pipe sends, on the side of the pipe only', () => {
    const AsText = definePipe({
      fqn: 'schema_test.AsText',
      mode: 'response',
      transform: (value) => JSON.stringify(value),
      properties: {
        'json-schema': (_options, ctx) =>
          ctx.direction === 'output' ? { type: 'string' } : undefined,
      },
    });

    class SettingsDto {
      @AsText() @Field('Record<string, string>') values!: Record<string, string>;
      @Field('date') savedAt!: Date;
    }
    setFqn(SettingsDto, 'schema_test.SettingsDto');

    class SaveSettingsDto {
      @Field(SettingsDto) settings!: SettingsDto;
    }
    setFqn(SaveSettingsDto, 'schema_test.SaveSettingsDto');

    @GraphqlResolver()
    class SettingsResolver {
      @GraphqlQuery() @Output(SettingsDto) settings(): undefined {
        return undefined;
      }

      @GraphqlMutation() @Input(SaveSettingsDto) @Output('boolean') save(): boolean {
        return true;
      }
    }

    const text = printSchema(schemaBuilder.build([SettingsResolver]));
    assert.ok(text.includes('type Settings {\n  values: String!\n  savedAt: DateTime!\n}'));
    assert.ok(text.includes('input SettingsInput {\n  values: JSON!\n  savedAt: DateTime!\n}'));
  });
});

describe('[5.3] mistakes', () => {
  test('[5.3.1] refuses resolvers without a query', () => {
    @GraphqlResolver()
    class MutationOnlyResolver {
      @GraphqlMutation() run(): undefined {
        return undefined;
      }
    }

    const error = testTool.errorOf(() => schemaBuilder.build([MutationOnlyResolver]));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphql.no-query');
  });
});

describe('[5.7] unions', () => {
  test('[5.7.1] a union of object types told apart is a GraphQL union in answers', () => {
    class CarDto {
      @Field("'car'") type = 'car' as const;
      @Field('string') model!: string;
    }
    setFqn(CarDto, 'shop.Car');
    class TruckDto {
      @Field("'truck'") type = 'truck' as const;
      @Field('number') load!: number;
    }
    setFqn(TruckDto, 'shop.Truck');
    class GarageDto {
      @Field('shop.Car | shop.Truck') vehicle!: CarDto | TruckDto;
    }
    setFqn(GarageDto, 'shop.Garage');

    @GraphqlResolver()
    class GarageResolver {
      @GraphqlQuery() @Output(GarageDto) garage(): undefined {
        return undefined;
      }
    }

    const schema = schemaBuilder.build([GarageResolver]);
    const text = printSchema(schema);
    assert.ok(text.includes('union CarOrTruck = Car | Truck'));
    assert.ok(text.includes('vehicle: CarOrTruck!'));
    const union = schema.getType('CarOrTruck') as GraphQLUnionType;
    const resolve = (value: unknown): unknown =>
      union.resolveType?.(value, undefined, undefined as never, union);
    assert.equal(resolve({ type: 'truck', load: 1 }), 'Truck');
    assert.equal(resolve(Object.assign(new CarDto(), { model: 'm' })), 'Car');
  });

  test('[5.7.2] a union named by its members keeps its name; __typename tells plain values apart', () => {
    class BikeDto {
      @Field('string') model!: string;
    }
    setFqn(BikeDto, 'velo.catalog.BikeDto');
    class PartDto {
      @Field('string') sku!: string;
    }
    setFqn(PartDto, 'velo.catalog.PartDto');
    variants.define('__typename', undefined, { Bike: BikeDto, Part: PartDto });
    graphqlUnions.name('SearchResult', [PartDto, BikeDto]);
    graphqlUnions.name('SearchResult', [BikeDto, PartDto]);

    @GraphqlResolver()
    class SearchResolver {
      @GraphqlQuery() @Output('List<velo.catalog.BikeDto | velo.catalog.PartDto>') search(): [] {
        return [];
      }
    }

    const schema = schemaBuilder.build([SearchResolver]);
    assert.ok(printSchema(schema).includes('union SearchResult = Bike | Part'));
    const union = schema.getType('SearchResult') as GraphQLUnionType;
    assert.equal(
      union.resolveType?.({ __typename: 'Part', sku: 's' }, undefined, undefined as never, union),
      'Part',
    );
    const clash = testTool.errorOf(() => {
      graphqlUnions.name('Found', [BikeDto, PartDto]);
    });
    assert.equal((clash as DeveloperError).code, 'leyyo.graphql.union-name-conflict');
    const invalid = testTool.errorOf(() => {
      graphqlUnions.name('__Found', [BikeDto]);
    });
    assert.equal((invalid as DeveloperError).code, 'leyyo.graphql.invalid-name');
  });
});

describe('[5.8] scalars from formats', () => {
  // Velo: an e-bike of the rental fleet and the branch ledger it is booked in.
  defineValidator({
    fqn: 'velo.rental.IsFleetSerial',
    primitive: 'number',
    message: 'Must be a fleet serial',
    check: (value) => (Number.isInteger(value) ? undefined : {}),
    properties: { 'json-schema': () => ({ type: 'integer' }) },
  });
  defineValidator({
    fqn: 'velo.rental.IsDockCode',
    message: 'Must be a dock code',
    check: (value) => (typeof value === 'string' ? undefined : {}),
  });

  class RentalBikeDto {
    @Field('leyyo.core.Integer') @Integer({ min: 0, max: 100 }) battery!: number;
    @Field('leyyo.core.Integer') @Integer({ min: 0, max: 5_000_000_000 }) odometerMeters!: number;
    @Field('leyyo.core.Integer') rides!: number;
    @Field('leyyo.core.Port') telemetryPort!: number;
    @Field('velo.rental.IsFleetSerial') serial!: number;
    @Field('bigint') ledger!: bigint;
    @Field('date') returnedAt!: Date;
    @Field('leyyo.core.Email') contact!: string;
    @Field('leyyo.core.Email | undefined') backupContact?: string;
  }
  setFqn(RentalBikeDto, 'velo.rental.RentalBikeDto');

  @GraphqlResolver()
  class RentalResolver {
    @GraphqlQuery() @Output(RentalBikeDto) bike(): undefined {
      return undefined;
    }
  }

  const text = printSchema(schemaBuilder.build([RentalResolver]));

  test('[5.8.1] an integer is Int only when its limits fit 32 bits, Float up to 2^53, else Long', () => {
    const bike = text.slice(text.indexOf('type RentalBike {'));
    for (const line of [
      'battery: Int!',
      'odometerMeters: Float!',
      'rides: Float!',
      'telemetryPort: Int!',
      'serial: Long!',
      'ledger: Long!',
    ]) {
      assert.ok(bike.includes(line), line);
    }
    assert.ok(text.includes('scalar Long'));
  });

  test('[5.8.2] a date is DateTime, a format with its own scalar that scalar with @specifiedBy', () => {
    assert.ok(text.includes('returnedAt: DateTime!'));
    assert.ok(text.includes('contact: Email!'));
    assert.ok(text.includes('backupContact: Email\n'));
    assert.ok(
      text.includes(
        'scalar Email @specifiedBy(url: "https://www.rfc-editor.org/rfc/rfc5321#section-4.1.2")',
      ),
    );
  });

  test('[5.8.3] a validator without a primitive named as a type is a developer error', () => {
    class DockDto {
      @Field('velo.rental.IsDockCode') code!: string;
    }
    setFqn(DockDto, 'velo.rental.DockDto');

    @GraphqlResolver()
    class DockResolver {
      @GraphqlQuery() @Output(DockDto) dock(): undefined {
        return undefined;
      }
    }

    assert.equal(
      testTool.codeOf(() => printSchema(schemaBuilder.build([DockResolver]))),
      'leyyo.core.format.no-primitive',
    );
  });

  test('[5.8.4] scalars read back into types: built-ins, formats by their scalar, unknown ones not', () => {
    testMatch.same(
      ['String', 'Int', 'Float', 'Boolean', 'ID', 'DateTime', 'Long', 'JSON', 'Email', 'Money'].map(
        (s) => graphqlScalars.typeOf(s),
      ),
      [
        'string',
        'leyyo.core.Integer',
        'number',
        'boolean',
        'leyyo.core.PlainText | leyyo.core.Integer',
        'date',
        'bigint',
        'unknown',
        'leyyo.core.Email',
        undefined,
      ],
    );
  });

  test('[5.8.5] a format type is its scalar, its validator alone a String; both say their format (site validators)', () => {
    class PersonDto {
      @Field('leyyo.core.Email') email!: string;
      @Field('string') @Email() emailAsSent!: string;
    }
    setFqn(PersonDto, 'velo.people.Person');
    const sdl = inputSdlOf(PersonDto, 'velo.people.PersonRequest');
    const expected =
      // leyyo-sample-start: graphql#1
      `input PersonInput {
  """Format email"""
  email: Email!

  """Format email"""
  emailAsSent: String!
}

"""An email address: a local part, @ and a domain in lower case"""
scalar Email @specifiedBy(url: "https://www.rfc-editor.org/rfc/rfc5321#section-4.1.2")`;
    // leyyo-sample-end
    assert.equal(sdl, expected);
  });

  test('[5.8.6] a constraint has no keyword in GraphQL; its rule is the field description (site validators)', () => {
    class BikeModelDto {
      @Field('string') @MaxLength(200) name!: string;
    }
    setFqn(BikeModelDto, 'velo.catalog.BikeModel');
    const sdl = inputSdlOf(BikeModelDto, 'velo.catalog.BikeModelRequest');
    const expected =
      // leyyo-sample-start: graphql#2
      `input BikeModelInput {
  """Length at most 200"""
  name: String!
}`;
    // leyyo-sample-end
    assert.equal(sdl, expected);
  });
});

describe('[5.9] interfaces', () => {
  // Velo: the short form of a bike and of its brand, as combos list them.
  @GraphqlInterface()
  class ShortDto {
    @Field('leyyo.core.PlainText | leyyo.core.Integer') id!: string;
    @Field('string') name!: string;
    @Field('string | undefined') icon?: string;
  }
  setFqn(ShortDto, 'velo.common.ShortDto');

  class BrandShortDto extends ShortDto {
    @Field('string | undefined') country?: string;
  }
  setFqn(BrandShortDto, 'velo.catalog.BrandShortDto');

  class BikeShortDto extends ShortDto {
    @Field('velo.catalog.BrandShortDto | undefined') brand?: BrandShortDto;
  }
  setFqn(BikeShortDto, 'velo.catalog.BikeShortDto');

  @GraphqlResolver()
  class ShortResolver {
    @GraphqlQuery() @Output('velo.catalog.BikeShortDto[]') bikes(): BikeShortDto[] {
      return [];
    }

    @GraphqlQuery() @Output('velo.common.ShortDto[]') shorts(): ShortDto[] {
      return [];
    }
  }

  const schema = schemaBuilder.build([ShortResolver]);
  const text = printSchema(schema);

  test('[5.9.1] a class of @GraphqlInterface is an interface its subclasses implement', () => {
    assert.ok(text.includes('interface Short {\n  id: ID!\n  name: String!\n  icon: String\n}'));
    assert.ok(text.includes('type BikeShort implements Short {'));
    assert.ok(text.includes('type BrandShort implements Short {'));
    assert.ok(text.includes('  brand: BrandShort\n'));
  });

  test('[5.9.2] a value of the interface type finds its type by its class, else by __typename', async () => {
    const bike = Object.assign(new BikeShortDto(), { id: 'b1', name: 'Kestrel' });
    // Plain graphql-js runs no @defer / @stream; the engine runs them.
    const plain = new GraphQLSchema({ ...schema.toConfig(), directives: specifiedDirectives });
    const result = await graphql({
      schema: plain,
      source: '{ shorts { __typename id name ... on BikeShort { brand { name } } } }',
      rootValue: {
        shorts: [bike, { __typename: 'BrandShort', id: 'r1', name: 'Velo' }],
      },
    });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      shorts: [
        { __typename: 'BikeShort', id: 'b1', name: 'Kestrel', brand: null },
        { __typename: 'BrandShort', id: 'r1', name: 'Velo' },
      ],
    });
  });

  test('[5.9.3] a resolver field with the name of a DTO field replaces it, with its own type', () => {
    class RackDto {
      @Field('object | undefined') bike?: unknown;
    }
    setFqn(RackDto, 'velo.rental.RackDto');

    @GraphqlResolver(RackDto)
    class RackResolver {
      @GraphqlQuery() @Output(RackDto) rack(): undefined {
        return undefined;
      }

      @GraphqlField({ name: 'bike', isBatch: true })
      @Output('(velo.catalog.BikeShortDto | undefined)[]')
      bikeShort(): unknown[] {
        return [];
      }
    }

    const rack = printSchema(schemaBuilder.build([RackResolver]));
    assert.ok(rack.includes('type Rack {\n  bike: BikeShort\n}'));
  });
});

describe('[5.10] value types', () => {
  test('[5.10.1] a class of @GraphqlValueType and its subclasses are value types', () => {
    @GraphqlValueType()
    @GraphqlInterface()
    class TagDto {
      @Field('string') id!: string;
    }
    class ColourTagDto extends TagDto {}
    class FrameDto {
      @Field('string') id!: string;
    }
    assert.ok(isGraphqlValueType(TagDto));
    assert.ok(isGraphqlValueType(ColourTagDto));
    assert.ok(!isGraphqlValueType(FrameDto));
  });

  test('[5.10.2] the paging DTOs of common-http are value types, without a marker', () => {
    class BikeList extends HttpList<unknown> {}
    assert.ok(isGraphqlValueType(HttpList));
    assert.ok(isGraphqlValueType(BikeList));
    assert.ok(isGraphqlValueType(HttpPagination));
    assert.ok(!isGraphqlValueType(PageQuery));
  });
});

describe('[5.11] names as given', () => {
  test('[5.11.1] @GraphqlName names a type as it is, as an input too', () => {
    @GraphqlName('OrderFilter')
    class OrderFilterDto {
      @Field('string | undefined') status?: string;
    }
    setFqn(OrderFilterDto, 'velo.orders.OrderFilterDto');
    class SearchDto {
      @Field('velo.orders.OrderFilterDto') filter!: OrderFilterDto;
    }
    setFqn(SearchDto, 'velo.orders.SearchDto');
    @GraphqlName('OrderLine')
    class LineDto {
      @Field('string') sku!: string;
    }
    setFqn(LineDto, 'velo.orders.LineDto');

    @GraphqlResolver()
    class OrderResolver {
      @GraphqlQuery() @Input(SearchDto) @Output('List<velo.orders.LineDto>') lines(): [] {
        return [];
      }
    }

    const text = printSchema(schemaBuilder.build([OrderResolver]));
    assert.ok(text.includes('input OrderFilter {'));
    assert.ok(text.includes('lines(filter: OrderFilter!): [OrderLine!]'));
    assert.ok(text.includes('type OrderLine {'));
  });

  test('[5.11.2] a name GraphQL does not take is refused as the class is defined', () => {
    const error = testTool.errorOf(() => {
      @GraphqlName('Order-Filter')
      class WrongDto {
        @Field('string') a!: string;
      }
      return WrongDto;
    });
    assert.equal((error as DeveloperError).code, 'leyyo.graphql.invalid-name');
  });
});

describe('[5.12] an SDL against the schema of the code', () => {
  class StockDto {
    @Field('string') sku!: string;
    @Field('leyyo.core.Integer') @Integer({ min: 0, max: 1000 }) count!: number;
  }
  setFqn(StockDto, 'velo.stock.StockDto');

  @GraphqlResolver()
  class StockResolver {
    @GraphqlQuery() @Output(StockDto) stock(): undefined {
      return undefined;
    }
  }

  const schema = schemaBuilder.build([StockResolver]);

  test('[5.12.1] a resolver field nullable at its top, extensions and federation definitions break nothing', () => {
    const sdl = [
      'extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: ["@key"])',
      'scalar _FieldSet',
      'directive @key(fields: _FieldSet!) repeatable on OBJECT',
      'type Stock @key(fields: "sku") { sku: String! count: Int! }',
      'extend type Query { stock: Stock! }',
    ].join('\n');
    testMatch.same(
      graphqlSdl.breakingChanges(sdl, schema).map((c) => c.description),
      [],
    );
    assert.ok(graphqlSdl.schemaOf(sdl).getQueryType()?.getFields()['stock'] !== undefined);
  });

  test('[5.12.2] a missing field or another type is a breaking change', () => {
    const sdl =
      'type Stock { sku: String! count: Int! branch: String }\ntype Query { stock: Stock }';
    const changes = graphqlSdl.breakingChanges(sdl, schema);
    assert.equal(changes.length, 1);
    assert.equal(changes[0]?.type, 'FIELD_REMOVED');
  });
});
