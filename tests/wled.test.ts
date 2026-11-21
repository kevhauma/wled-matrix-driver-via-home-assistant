import {
    DEFAULT_TEXT_SETTINGS,
    EntityIds,
    PANEL_ENTITIES,
    PanelEntity,
    PlainDisplay,
    RGBColor,
    TextSettings,
} from '../entities.ts';
import { decodeLedEntries } from '../public/ledEntries.js';
import { Reading } from '../readings.ts';
import {
    createWledTarget,
    resolveDisplay,
    segmentIdsOf,
    toDisplayText,
    toEntityValues,
    toWledPayload,
} from '../wled.ts';
import { PANEL_LEDS, SOLAR } from './glyphFixtures.ts';
import { Decision } from '../whatToShow.ts';

const assertSame = (actual: unknown, expected: unknown, message: string): void => {
    if (actual !== expected) {
        throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
    }
};

const BRIGHTNESS = 96;

/** The global every text view below resolves against. */
const GLOBAL_TEXT: TextSettings = DEFAULT_TEXT_SETTINGS;

const NO_OTHERS = toEntityValues(new Map());

const buildPayload = (decision: Decision, readings: Record<string, Reading>) =>
    toWledPayload({
        decision,
        entities: PANEL_ENTITIES,
        flowDisplays: [],
        states: new Map(),
        readings: new Map(Object.entries(readings)),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

type Segment = Record<string, unknown>;

const firstSegment = (payload: Record<string, unknown>): Segment => {
    const segments = payload.seg as Segment[];
    return segments[0];
};

Deno.test('nothing to show turns the device off', () => {
    const payload = buildPayload({ show: 'nothing', reason: 'the television is playing' }, {});

    assertSame(payload.on, false, 'off');
    assertSame(payload.seg, undefined, 'and says nothing about segments');
});

Deno.test('a percent reading becomes the Percent effect with ix as the value', () => {
    const payload = buildPayload(
        { show: 'entity', entityId: EntityIds.Battery },
        { [EntityIds.Battery]: { kind: 'percent', percent: 64 } },
    );
    const segment = firstSegment(payload);

    assertSame(payload.on, true, 'on');
    assertSame(payload.bri, BRIGHTNESS, 'brightness');
    assertSame(segment.fx, 98, 'Percent effect');
    assertSame(segment.ix, 64, 'ix carries the percentage');
    assertSame(segment.sx, 255, 'sx is the slide speed, not the value');
    assertSame(segment.n, '', 'a bar has no text');
    assertSame(segment.m12, 1, 'expanded as a Bar, a row per 1D pixel');
    assertSame(segment.tp, true, 'transposed, so the rows are columns');
    assertSame(segment.rY, true, 'reversed before the transpose, so it fills from the left');
});

Deno.test('a temperature becomes scrolling text with its unit', () => {
    const payload = buildPayload(
        { show: 'entity', entityId: EntityIds.Temperature },
        { [EntityIds.Temperature]: { kind: 'temperature', degrees: 18.4, unit: 'C' } },
    );
    const segment = firstSegment(payload);

    assertSame(segment.fx, 122, 'Scrolling Text effect');
    assertSame(segment.n, '18C', 'rounded, with the unit from the entity');
    assertSame(segment.tp, false, 'not transposed, or the text would come out sideways');
});

Deno.test('a media title becomes the segment name', () => {
    const payload = buildPayload(
        { show: 'entity', entityId: EntityIds.Speaker },
        { [EntityIds.Speaker]: { kind: 'text', candidates: ['Lucid - Windwaker'], isPlaying: true } },
    );
    const segment = firstSegment(payload);

    assertSame(segment.n, 'Lucid - Windwaker', 'the text WLED will scroll');
});

/** The ids a payload draws on, rather than switches off. */
const drawnIds = (segments: Segment[]): string =>
    segments.filter(segment => segment.on !== false).map(segment => segment.id).join(' ');

Deno.test('segments other than the one being shown are switched off', () => {
    const entities: PanelEntity[] = [
        ...PANEL_ENTITIES,
        {
            entityId: 'sensor.other',
            kind: 'percent',
            display: { style: 'bar', segmentId: 3, color: [0, 0, 255], trackColor: [0, 0, 0] },
        },
    ];

    const payload = toWledPayload({
        decision: { show: 'entity', entityId: EntityIds.Battery },
        entities,
        flowDisplays: [],
        states: new Map(),
        readings: new Map([[EntityIds.Battery, { kind: 'percent', percent: 10 } as Reading]]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

    const segments = payload.seg as Segment[];
    const off = segments.filter(segment => segment.on === false).map(segment => segment.id);
    assertSame(segments[0].id, 0, 'the shown segment');
    assertSame(off.includes(3), true, 'the segment another display draws on, switched off rather than emptied');
    assertSame(off.includes(2), true, 'and one no display names, which a stale body may have left lit');
    assertSame(off.includes(0), false, 'but not its own');
});

Deno.test('a shorter whole form is preferred over cutting the longer one', () => {
    const entity = PANEL_ENTITIES[0];

    const fitted = toDisplayText(resolveDisplay(entity.display, ''), {
        kind: 'text',
        candidates: ['Superstitious Fantasy - Windwaker', 'Superstitious Fantasy'],
        isPlaying: true,
    }, NO_OTHERS);
    assertSame(fitted, 'Superstitious Fantasy', 'dropped the artist rather than cutting it mid-word');
});

Deno.test('text with no form that fits is cut to the segment name limit', () => {
    const entity = PANEL_ENTITIES[0];

    const long = toDisplayText(resolveDisplay(entity.display, ''), {
        kind: 'text',
        candidates: ['A title that runs well past the thirty-two character segment name limit'],
        isPlaying: true,
    }, NO_OTHERS);
    assertSame(long.length <= 32, true, `fits the limit, got ${long.length}`);
});

Deno.test('non-ASCII is folded, not dropped, because the device fonts are ASCII', () => {
    const entity = PANEL_ENTITIES[0];

    const accented = toDisplayText(resolveDisplay(entity.display, ''), {
        kind: 'text',
        candidates: ['Björk • Army'],
        isPlaying: true,
    }, NO_OTHERS);
    assertSame(accented, 'Bjork * Army', 'folded to its ASCII stand-ins');
});

/**
 * The bug this guards: `n: ''` is not a blank panel. Scrolling Text falls back
 * to drawing the date, so a reading the fonts cannot draw used to come out as
 * today's date — and so did a sensor that had dropped off.
 */
Deno.test('text with nothing drawable left switches the segment off', () => {
    const entity = PANEL_ENTITIES.find(candidate => candidate.kind === 'text') ?? PANEL_ENTITIES[0];

    const kanji = buildPayload(
        { show: 'entity', entityId: entity.entityId },
        { [entity.entityId]: { kind: 'text', candidates: ['春泥棒'], isPlaying: true } },
    );
    assertSame(firstSegment(kanji).on, false, 'a title with no ASCII at all');

    const cyrillic = buildPayload(
        { show: 'entity', entityId: entity.entityId },
        { [entity.entityId]: { kind: 'text', candidates: ['Полюбила не того'], isPlaying: true } },
    );
    // This one folds to two spaces, which is not empty and so escapes WLED's
    // own date fallback — it would have drawn a blank panel instead.
    assertSame(firstSegment(cyrillic).on, false, 'a title that folds to whitespace');

    const dropped = buildPayload(
        { show: 'entity', entityId: entity.entityId },
        { [entity.entityId]: { kind: 'unavailable' } },
    );
    assertSame(firstSegment(dropped).on, false, 'a sensor that has dropped off');
});

Deno.test('a separator surviving the fold is not enough to send', () => {
    const entity = PANEL_ENTITIES.find(candidate => candidate.kind === 'text') ?? PANEL_ENTITIES[0];

    const payload = buildPayload(
        { show: 'entity', entityId: entity.entityId },
        { [entity.entityId]: { kind: 'text', candidates: ['ヨルシカ - 春泥棒'], isPlaying: true } },
    );
    assertSame(firstSegment(payload).on, false, 'a bare dash says no more than the date did');
});

Deno.test('a bar with a non-numeric reading draws empty rather than full', () => {
    const payload = buildPayload(
        { show: 'entity', entityId: EntityIds.Battery },
        { [EntityIds.Battery]: { kind: 'unavailable' } },
    );
    const segment = firstSegment(payload);

    assertSame(segment.ix, 0, 'empty');
});

const CUSTOM_ENTITY: PanelEntity = {
    entityId: 'media_player.custom',
    kind: 'text',
    display: {
        style: 'custom',
        payload: {
            seg: [
                { id: 1, fx: 122, n: '{{title}}', sx: 80 },
                { id: 2, fx: 98, ix: '{{percent}}' },
            ],
        },
    },
};

const buildCustomPayload = (reading: Reading, entities?: PanelEntity[]) =>
    toWledPayload({
        decision: { show: 'entity', entityId: CUSTOM_ENTITY.entityId },
        entities: entities ?? [CUSTOM_ENTITY],
        flowDisplays: [],
        states: new Map(),
        readings: new Map([[CUSTOM_ENTITY.entityId, reading]]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

Deno.test('a custom display sends its own body, with the reading filled in', () => {
    const payload = buildCustomPayload({
        kind: 'text',
        candidates: ['Lucid - Windwaker', 'Lucid'],
        isPlaying: true,
        title: 'Lucid',
        artist: 'Windwaker',
    });
    const segments = payload.seg as Segment[];

    assertSame(drawnIds(segments), '1 2', 'both of its segments');
    assertSame(segments[0].n, 'Lucid', 'the title alone, because that is what it asked for');
    assertSame(segments[0].sx, 80, 'its own slider, untouched');
    assertSame(payload.bri, BRIGHTNESS, 'the brightness it did not set');
    assertSame(payload.on, true, 'and the on it did not set');
});

Deno.test('a whole-string placeholder arrives as a number', () => {
    const payload = buildCustomPayload({ kind: 'percent', percent: 64 });
    const segments = payload.seg as Segment[];

    assertSame(segments[1].ix, 64, 'the percentage');
    assertSame(typeof segments[1].ix, 'number', 'as a number — a string there is a dead slider');
});

Deno.test('a custom body that sets bri keeps it', () => {
    const entity: PanelEntity = {
        ...CUSTOM_ENTITY,
        display: { style: 'custom', payload: { bri: 12, seg: [{ id: 1, n: '{{value}}' }] } },
    };
    const payload = toWledPayload({
        decision: { show: 'entity', entityId: entity.entityId },
        entities: [entity],
        flowDisplays: [],
        states: new Map(),
        readings: new Map([[entity.entityId, { kind: 'percent', percent: 5 } as Reading]]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

    assertSame(payload.bri, 12, 'its own, not the slider');
});

Deno.test('a custom display still switches the other entities segments off', () => {
    const entities = [...PANEL_ENTITIES, CUSTOM_ENTITY];
    const payload = buildCustomPayload({ kind: 'percent', percent: 10 }, entities);
    const segments = payload.seg as Segment[];

    assertSame(drawnIds(segments), '1 2', 'its two');
    assertSame(segments[2].id, 0, 'then segment 0, which the others draw on');
    assertSame(segments[2].on, false, 'switched off rather than emptied');
});

Deno.test('a custom display is not switched off by an entity sharing its segment', () => {
    const other: PanelEntity = {
        entityId: 'sensor.other',
        kind: 'percent',
        display: { style: 'bar', segmentId: 1, color: [0, 0, 255], trackColor: [0, 0, 0] },
    };
    const payload = buildCustomPayload({ kind: 'percent', percent: 10 }, [CUSTOM_ENTITY, other]);
    const segments = payload.seg as Segment[];

    assertSame(drawnIds(segments), '1 2', 'its own two, segment 1 not switched off');
    assertSame(segments[0].id, 1, 'segment 1 is still its own');
});

Deno.test('a placeholder the reading cannot supply is empty rather than an error', () => {
    const payload = buildCustomPayload({ kind: 'unavailable' });
    const segments = payload.seg as Segment[];

    assertSame(segments[0].n, '', 'no title');
    assertSame(segments[1].ix, 0, 'and an empty bar, as a bar display would draw');
});

/** Fields a view can leave behind on a segment, which the next has to undo. */
const CARRIED_FIELDS = [
    'start', 'stop', 'startY', 'stopY', 'grp', 'spc', 'of', 'on', 'bri', 'frz', 'n', 'fx', 'sx', 'ix',
    'c1', 'c2', 'c3', 'o1', 'o2', 'o3', 'pal', 'm12', 'si', 'cct', 'rev', 'mi', 'rY', 'mY', 'tp', 'col',
];

const assertSaysEveryField = (segment: Segment, message: string): void => {
    const missing = CARRIED_FIELDS.filter(field => !(field in segment));
    assertSame(missing.join(' '), '', `${message} sets every field`);
};

Deno.test('every drawn segment says every field, so nothing carries over from the view before', () => {
    const bar = buildPayload(
        { show: 'entity', entityId: EntityIds.Battery },
        { [EntityIds.Battery]: { kind: 'percent', percent: 64 } },
    );
    const text = buildPayload(
        { show: 'entity', entityId: EntityIds.Temperature },
        { [EntityIds.Temperature]: { kind: 'temperature', degrees: 18, unit: 'C' } },
    );
    const custom = buildCustomPayload({ kind: 'percent', percent: 10 });

    assertSaysEveryField(firstSegment(bar), 'a bar');
    assertSaysEveryField(firstSegment(text), 'text');
    for (const segment of (custom.seg as Segment[]).filter(segment => segment.on !== false)) {
        assertSaysEveryField(segment, `custom segment ${segment.id}`);
    }
    assertSame(firstSegment(text).o1, false, 'a bar’s o1 would turn the text into a gradient');
    assertSame(firstSegment(text).tp, false, 'and its tp would turn it sideways');
});

Deno.test('a custom segment that names nothing else is reset to the whole panel and the device defaults', () => {
    const segments = buildCustomPayload({ kind: 'percent', percent: 10 }).seg as Segment[];

    assertSame(segments[0].stop, 32, 'every column');
    assertSame(segments[0].stopY, 8, 'every row');
    assertSame(segments[0].frz, false, 'not still frozen by a glyph');
    assertSame(segments[0].on, true, 'and on, even if the last view switched it off');
    assertSame(segments[1].c1, 128, 'a slider it does not name is the default');
    assertSame(segments[1].sx, 128, 'and so is sx, which only the other segment sets');
});

Deno.test('a custom segment keeps what it names, and a col it only partly fills is completed', () => {
    const entity: PanelEntity = {
        ...CUSTOM_ENTITY,
        display: {
            style: 'custom',
            payload: {
                seg: [
                    { id: 1, start: 8, stop: 32, fx: 0, col: [[255, 0, 0]] },
                    { id: 2, start: 0, len: 8 },
                    { id: 3, on: false },
                ],
            },
        },
    };
    const payload = toWledPayload({
        decision: { show: 'entity', entityId: entity.entityId },
        entities: [entity],
        flowDisplays: [],
        states: new Map(),
        readings: new Map([[entity.entityId, { kind: 'percent', percent: 5 } as Reading]]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });
    const segments = payload.seg as Segment[];

    assertSame(segments[0].start, 8, 'its own start');
    assertSame(JSON.stringify(segments[0].col), '[[255,0,0],[0,0,0],[0,0,0]]', 'its colour, and black behind it');
    assertSame('stop' in segments[1], false, 'no stop, which WLED would read instead of len');
    assertSame(segments[1].len, 8, 'its len');
    assertSame(JSON.stringify(segments[2]), '{"id":3,"on":false}', 'a segment it only switches off is left alone');
});

Deno.test('a decision naming an unregistered entity is a programming error', () => {
    let threw = false;
    try {
        buildPayload({ show: 'entity', entityId: 'sensor.nope' }, {});
    } catch {
        threw = true;
    }
    assertSame(threw, true, 'threw rather than sending something arbitrary');
});

Deno.test('an unchanged payload is not sent twice', () => {
    const bodies: string[] = [];
    const target = createWledTarget({
        ip: '',
        onSend: body => {
            bodies.push(body);
        },
    });

    const run = async () => {
        const first = await target.send({ on: true, bri: 96 });
        const repeat = await target.send({ on: true, bri: 96 });
        const changed = await target.send({ on: false });

        assertSame(first !== undefined, true, 'the first send went out');
        assertSame(repeat, undefined, 'the repeat was dropped');
        assertSame(changed !== undefined, true, 'a different payload went out');
        assertSame(bodies.length, 2, 'only two bodies reported');
    };

    return run();
});

Deno.test('every drawn segment is switched to fx 0 first, so WLED restarts its effect', async () => {
    const bodies: string[] = [];
    const target = createWledTarget({ ip: '', onSend: body => bodies.push(body) });
    const iconText = iconTextPayload(solarDisplay);
    const sentSegments = (iconText.seg as Segment[]).length;
    await target.send(iconText);

    const wire = JSON.parse(bodies[0]).seg as Segment[];
    const drawn = wire.filter(segment => segment.on !== false && segment.fx !== 0);
    const frozen = drawn.filter(segment => segment.frz === true);
    const scrolling = drawn.filter(segment => segment.frz !== true);
    assertSame(frozen.length, 1, 'the icon is drawn');
    assertSame(scrolling.length, 1, 'and so is the text');

    const textAt = wire.indexOf(scrolling[0]);
    assertSame(wire[textAt - 1].id, scrolling[0].id, 'the entry before the text is its own segment');
    assertSame(wire[textAt - 1].fx, 0, 'switching it to fx 0');
    assertSame(wire.length, sentSegments + 1, 'and only the text got one: a reset would black out the icon');
});

const textDisplay = (text: string): PlainDisplay =>
    ({ style: 'text', segmentId: 0, text, settings: { speed: 60 } });

Deno.test('a text template puts anything around the value, which is a suffix', () => {
    const power: Reading = { kind: 'text', candidates: ['1234'], isPlaying: false };

    const drawn = toDisplayText(textDisplay('PV {{value}}W'), power, NO_OTHERS);

    assertSame(drawn, 'PV 1234W', 'prefix and suffix around the value');
});

Deno.test('a text template is fitted per form of the value, keeping its own text', () => {
    const song: Reading = {
        kind: 'text',
        candidates: ['Superstitious Fantasy - Windwaker', 'Superstitious Fantasy'],
        isPlaying: true,
    };

    const drawn = toDisplayText(textDisplay('> {{value}} <'), song, NO_OTHERS);

    assertSame(drawn, '> Superstitious Fantasy <', 'dropped the artist, kept both ends');
});

Deno.test('a text template draws nothing for a reading that has dropped off', () => {
    const drawn = toDisplayText(textDisplay('PV {{value}}W'), { kind: 'unavailable' }, NO_OTHERS);

    assertSame(drawn, '', 'not the template around a gap');
});

Deno.test('one display can draw two entities, each read as the panel draws it', () => {
    const inside: PanelEntity = {
        entityId: 'sensor.inside',
        kind: 'temperature',
        display: textDisplay('in {{value}} out {{sensor.outside}}'),
    };
    const outside: PanelEntity = {
        entityId: 'sensor.outside',
        kind: 'temperature',
        // Its own template is not used by the reference, or two could refer
        // to each other.
        display: textDisplay('OUT {{value}}'),
    };
    const readings = new Map<string, Reading>([
        ['sensor.inside', { kind: 'temperature', degrees: 21.2, unit: 'C' }],
        ['sensor.outside', { kind: 'temperature', degrees: 7.6, unit: 'C' }],
    ]);

    const payload = toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.inside' },
        entities: [inside, outside],
        flowDisplays: [],
        states: new Map(),
        readings,
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

    assertSame(firstSegment(payload).n, 'in 21C out 8C', 'both, rounded, with their units');
});

Deno.test('a display set in the flow replaces the entity’s own, and its segment is switched off otherwise', () => {
    const temperature: PanelEntity = {
        entityId: 'sensor.temperature',
        kind: 'temperature',
        display: textDisplay('{{value}}'),
    };
    const override = { ...textDisplay('temp {{value}}'), segmentId: 2 };
    const readings = new Map<string, Reading>([
        ['sensor.temperature', { kind: 'temperature', degrees: 18, unit: 'C' }],
    ]);

    const overridden = toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.temperature', display: override },
        entities: [temperature],
        flowDisplays: [override],
        states: new Map(),
        readings,
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });
    const own = toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.temperature' },
        entities: [temperature],
        flowDisplays: [override],
        states: new Map(),
        readings,
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

    const overriddenSegments = overridden.seg as Segment[];
    const ownSegments = own.seg as Segment[];
    assertSame(overriddenSegments[0].n, 'temp 18C', 'drawn by the override');
    assertSame(overriddenSegments[0].id, 2, 'on its segment');
    assertSame(overriddenSegments[1].id === 0 && overriddenSegments[1].on, false, 'the entity’s own segment off');
    assertSame(ownSegments[1].id === 2 && ownSegments[1].on, false, 'and the override’s, when it is not drawn');
});

const SUN_ICON = {
    style: 'custom' as const,
    payload: {
        seg: [
            { id: 1, fx: 0, i: [0, 64, '000000', 18, 22, 'FFC800'] },
            { id: 2, fx: 122, n: '{{value}}', ix: 128, c2: 0 },
        ],
    },
};

const weather: PanelEntity = {
    entityId: 'weather.home',
    kind: 'text',
    display: {
        style: 'byState',
        cases: [{ test: 'is', states: ['sunny', 'clear-night'], display: SUN_ICON }],
        otherwise: textDisplay('{{value}}'),
    },
};

const weatherPayload = (state: string) =>
    toWledPayload({
        decision: { show: 'entity', entityId: 'weather.home' },
        entities: [weather],
        flowDisplays: [],
        readings: new Map([['weather.home', { kind: 'text', candidates: [state], isPlaying: false } as Reading]]),
        states: new Map([['weather.home', state]]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

Deno.test('a display chosen by state draws the case listing the state, as its custom body', () => {
    const segments = weatherPayload('clear-night').seg as Segment[];

    assertSame(segments[0].id, 1, 'the icon segment');
    assertSame(JSON.stringify(segments[0].i), JSON.stringify([0, 64, '000000', 18, 22, 'FFC800']), 'its pixels');
    assertSame(segments[1].n, 'clear-night', 'and the state beside it');
    assertSame(segments.some(segment => segment.id === 0 && segment.on === true), false, 'not the text case');
});

Deno.test('a state no case lists draws otherwise, and the other case’s segments go off', () => {
    const segments = weatherPayload('rainy').seg as Segment[];

    assertSame(segments[0].id === 0 && segments[0].n, 'rainy', 'the otherwise text on segment 0');
    const off = segments.filter(segment => segment.on === false).map(segment => segment.id);
    assertSame(off.slice(0, 2).join(' '), '1 2', 'the icon case’s segments switched off, so nothing lingers');
});

Deno.test('a case can pick on the state as a number, and a state that is not one matches neither', () => {
    const hot = textDisplay('HOT');
    const cold = textDisplay('COLD');
    const display = {
        style: 'byState' as const,
        cases: [
            { test: 'above' as const, value: 25, display: hot },
            { test: 'below' as const, value: 5, display: cold },
        ],
        otherwise: textDisplay('{{value}}'),
    };

    assertSame(resolveDisplay(display, '25.5'), hot, 'above');
    assertSame(resolveDisplay(display, '25'), display.otherwise, 'strictly above');
    assertSame(resolveDisplay(display, '-3'), cold, 'below');
    assertSame(resolveDisplay(display, 'unavailable'), display.otherwise, 'not a number');
    assertSame(resolveDisplay(display, ''), display.otherwise, 'and empty is not zero');
});

const solarDisplay = {
    style: 'iconText' as const,
    pixels: decodeLedEntries(SOLAR, PANEL_LEDS) as string[],
    // The picture runs a column under the text, which Lighten allows.
    textStart: 8,
    text: '{{value}}',
    settings: {
        color: [230, 255, 244] as RGBColor,
        speed: 128,
        font: 1 as const,
        yOffset: 161,
    },
};

const iconTextPayload = (display: PlainDisplay, others: PanelEntity[] = []) =>
    toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.solar' },
        entities: [{ entityId: 'sensor.solar', kind: 'text', display }, ...others],
        flowDisplays: [],
        readings: new Map([['sensor.solar', { kind: 'text', candidates: ['1.2kW'], isPlaying: false } as Reading]]),
        states: new Map([['sensor.solar', '1.2kW']]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });

Deno.test('an icon beside text sends the glyph exactly as the hand-written body did', () => {
    const segments = iconTextPayload(solarDisplay).seg as Segment[];

    assertSame(segments[0].id, 0, 'the icon on segment 0');
    assertSame(JSON.stringify(segments[0].i), JSON.stringify(SOLAR), 'its pixels, byte for byte');
    assertSame(segments[0].frz, true, 'frozen, so the effect does not draw over it');
    assertSame(segments[0].stop, 32, 'across the whole panel');
});

Deno.test('an icon beside text starts the text where it says, in its own font and offset', () => {
    const text = (iconTextPayload(solarDisplay).seg as Segment[])[1];

    assertSame(text.id, 1, 'the text on segment 1');
    assertSame(text.start, 8, 'from its own start');
    assertSame(text.stop, 32, 'to the edge');
    assertSame(text.n, '1.2kW', 'the template, filled');
    assertSame(text.fx, 122, 'Scrolling Text');
    assertSame(text.c2, 64, 'font 1, at the lowest c2 that picks it');
    assertSame(text.ix, 161, 'the Y offset');
    assertSame(text.c1, 0, 'no trail');
    assertSame(text.bm, 8, 'blended with Lighten over the icon');
    assertSame(JSON.stringify((text.col as unknown[])[0]), JSON.stringify([230, 255, 244]), 'its colour');
});

Deno.test('an icon beside text switches off the other segments, and owns 0 and 1', () => {
    const elsewhere: PanelEntity = {
        entityId: 'sensor.other',
        kind: 'text',
        display: { style: 'text', segmentId: 2, text: '{{value}}', settings: { color: [1, 2, 3], speed: 1 } },
    };
    const segments = iconTextPayload(solarDisplay, [elsewhere]).seg as Segment[];
    const off = segments.filter(segment => segment.on === false).map(segment => segment.id);

    assertSame(off.includes(0) || off.includes(1), false, 'not its own');
    assertSame(off.includes(2), true, 'but the other entity’s segment');
    assertSame(segmentIdsOf(solarDisplay).join(' '), '0 1', 'its own');
});

Deno.test('an icon beside text keeps the icon and darkens only the text half', () => {
    const payload = toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.solar' },
        entities: [{ entityId: 'sensor.solar', kind: 'text', display: solarDisplay }],
        flowDisplays: [],
        readings: new Map([['sensor.solar', { kind: 'unavailable' } as Reading]]),
        states: new Map([['sensor.solar', 'unavailable']]),
        brightness: BRIGHTNESS,
        textSettings: GLOBAL_TEXT,
    });
    const segments = payload.seg as Segment[];

    assertSame(segments[0].frz, true, 'the icon still says which entity this is');
    assertSame(segments[1].on, false, 'the text half off, not named with an empty string');
    assertSame(segments[1].n, undefined, 'so the date cannot scroll in beside the icon');
});

Deno.test('an icon beside text works as a case of a display chosen by state', () => {
    const display = {
        style: 'byState' as const,
        cases: [{ test: 'is' as const, states: ['1.2kW'], display: solarDisplay }],
        otherwise: textDisplay('{{value}}'),
    };
    const segments = iconTextPayload(display as unknown as PlainDisplay).seg as Segment[];

    assertSame(JSON.stringify(segments[0].i), JSON.stringify(SOLAR), 'the case’s glyph');
    assertSame(segments[1].start, 8, 'and its text');
});

const oneTextView = (settings: Record<string, unknown>, global = GLOBAL_TEXT) => {
    const display = { style: 'text' as const, segmentId: 0, text: '{{value}}', settings };
    const payload = toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.a' },
        entities: [{ entityId: 'sensor.a', kind: 'text', display }] as PanelEntity[],
        flowDisplays: [],
        states: new Map(),
        readings: new Map([['sensor.a', { kind: 'text', candidates: ['hi'], isPlaying: false } as Reading]]),
        brightness: BRIGHTNESS,
        textSettings: global,
    });
    return firstSegment(payload);
};

Deno.test('every slider the effect has goes out on a text segment', () => {
    const segment = oneTextView({});

    assertSame(segment.sx, GLOBAL_TEXT.speed, 'the speed');
    assertSame(segment.ix, GLOBAL_TEXT.yOffset, 'the Y offset');
    assertSame(segment.c1, 0, 'the trail, where a plain text segment used to inherit 128');
    assertSame(segment.c2, 0, 'the font');
    assertSame(segment.c3, 16, 'the rotation, where upright is 16 rather than 0');
    assertSame(segment.o1, false, 'the gradient checkbox');
    assertSame(segment.o3, false, 'and the scroll direction');
});

Deno.test('a view with no settings of its own takes every one from the global', () => {
    const global: TextSettings = {
        ...GLOBAL_TEXT,
        color: [1, 2, 3],
        speed: 11,
        trail: 200,
        font: 3,
        rotation: 'upsideDown',
        gradient: true,
        gradientColor: [9, 8, 7],
        reverse: true,
    };
    const segment = oneTextView({}, global);

    assertSame(segment.sx, 11, 'the global speed');
    assertSame(segment.c1, 200, 'the global trail');
    assertSame(segment.c2, 192, 'font 3 as the lowest c2 that picks it');
    assertSame(segment.c3, 0, 'a half turn is c3 0');
    assertSame(segment.o1, true, 'the global gradient');
    assertSame(segment.o3, true, 'the global direction');
    const colours = segment.col as unknown[];
    assertSame(JSON.stringify(colours[0]), '[1,2,3]', 'the global colour');
    assertSame(JSON.stringify(colours[2]), '[9,8,7]', 'and its far end in col[2], where a gradient ends');
});

Deno.test('a view overrides only the settings it names, and the rest still follow the global', () => {
    const segment = oneTextView({ speed: 5, trail: 90 });

    assertSame(segment.sx, 5, 'its own speed');
    assertSame(segment.c1, 90, 'its own trail');
    assertSame(segment.ix, GLOBAL_TEXT.yOffset, 'the global Y offset, which it did not take over');
    assertSame(segment.c3, 16, 'and the global rotation');
});

Deno.test('a false override is an override, not an absence', () => {
    const global: TextSettings = { ...GLOBAL_TEXT, gradient: true, reverse: true };
    const segment = oneTextView({ gradient: false, reverse: false }, global);

    assertSame(segment.o1, false, 'the view turned the gradient off against a global that has it on');
    assertSame(segment.o3, false, 'and the direction back');
});

Deno.test('both styles that draw text read the same settings', () => {
    const global: TextSettings = { ...GLOBAL_TEXT, trail: 40, rotation: 'clockwise', reverse: true };
    const plain = oneTextView({ speed: 99 }, global);
    const icon = (toWledPayload({
        decision: { show: 'entity', entityId: 'sensor.solar' },
        entities: [{
            entityId: 'sensor.solar',
            kind: 'text',
            display: { ...solarDisplay, settings: { speed: 99 } },
        }] as PanelEntity[],
        flowDisplays: [],
        states: new Map(),
        readings: new Map([['sensor.solar', { kind: 'text', candidates: ['hi'], isPlaying: false } as Reading]]),
        brightness: BRIGHTNESS,
        textSettings: global,
    }).seg as Segment[])[1];

    for (const slider of ['sx', 'ix', 'c1', 'c2', 'c3', 'o1', 'o3']) {
        assertSame(icon[slider], plain[slider], `${slider} is the same on the icon view's text half`);
    }
});
