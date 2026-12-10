import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  clearSourceCache,
  defaultSourceUrls,
  fetchInitialPartitionSources,
  parseCensusTable,
  parseColonias,
} from "./initial-partition.sources.js";

describe("parseColonias", () => {
  const square = { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]] };

  it("reads the name, IMEPLAN's municipality and the geometry of each colonia", () => {
    expect(
      parseColonias({ type: "FeatureCollection", features: [{ geometry: square, properties: { nombre: " Americana ", municipio: 41 } }] }),
    ).toEqual([{ name: "Americana", imeplanMunicipality: 41, geometry: square }]);
  });

  it("names a colonia without a name, and skips features that are not polygons or have no properties", () => {
    expect(
      parseColonias({
        features: [
          { geometry: square, properties: { nombre: "  ", municipio: "120" } },
          { geometry: square, properties: { municipio: 99 } },
          { geometry: { type: "Point", coordinates: [0, 0] }, properties: { nombre: "Point" } },
          { geometry: null, properties: { nombre: "Nothing" } },
          { geometry: square },
        ],
      }),
    ).toEqual([
      { name: "Unnamed colonia", imeplanMunicipality: 120, geometry: square },
      { name: "Unnamed colonia", imeplanMunicipality: 99, geometry: square },
    ]);
  });

  it("refuses anything that is not a FeatureCollection", () => {
    expect(() => parseColonias({ type: "Feature" })).toThrow("not a GeoJSON FeatureCollection");
  });
});

describe("parseCensusTable", () => {
  const header = "ENTIDAD,NOM_ENT,MUN,NOM_MUN,LOC,NOM_LOC,AGEB,MZA,POBTOT";

  it("keeps the blocks and the municipality totals of the metropolitan area only", () => {
    const table = parseCensusTable(
      [
        header,
        "14,Jalisco,039,Guadalajara,0000,Total del municipio,0000,000,1385629",
        "14,Jalisco,039,Guadalajara,0001,Guadalajara,0000,000,1385629",
        "14,Jalisco,039,Guadalajara,0001,Guadalajara,0010,000,3001",
        "14,Jalisco,039,Guadalajara,0001,Guadalajara,0010,001,120",
        "14,Jalisco,120,Zapopan,0001,Zapopan,0451,017,*",
        "14,Jalisco,001,Acatic,0001,Acatic,0010,001,55",
      ].join("\r\n"),
    );
    expect(table.municipalityPopulation).toEqual(new Map([["14039", 1385629]]));
    expect(table.blockPopulation).toEqual(
      new Map([
        ["1403900010010001", 120],
        // The census suppresses small counts with an asterisk.
        ["1412000010451017", null],
      ]),
    );
  });

  it("reads quoted cells, with commas and doubled quotes inside", () => {
    const table = parseCensusTable([header, '14,Jalisco,098,"San Pedro Tlaquepaque, ""centro""",0001,"Tlaquepaque",0020,004,"77"'].join("\n"));
    expect(table.blockPopulation).toEqual(new Map([["1409800010020004", 77]]));
  });

  it("names the column the table lacks", () => {
    expect(() => parseCensusTable("ENTIDAD,MUN,LOC,AGEB,MZA\n14,039,0001,0010,001")).toThrow("no POBTOT column");
  });
});

describe("fetchInitialPartitionSources", () => {
  // Clockwise, as shapefiles store outer rings.
  const ring = (west: number, south: number) => [
    [west, south],
    [west, south + 1],
    [west + 1, south + 1],
    [west + 1, south],
    [west, south],
  ];
  const marco = zipSync({
    "conjunto_de_datos/14mun.shp": polygonShapefile([ring(0, 0), ring(5, 5)]),
    "conjunto_de_datos/14mun.dbf": dbase(
      [
        ["CVE_MUN", 3],
        ["CVEGEO", 5],
        ["NOMGEO", 40],
      ],
      [
        ["039", "14039", "Guadalajara"],
        ["001", "14001", "Acatic"],
      ],
    ),
    "conjunto_de_datos/14m.shp": polygonShapefile([ring(0, 0), ring(9, 9)]),
    "conjunto_de_datos/14m.dbf": dbase(
      [
        ["CVE_MUN", 3],
        ["CVEGEO", 16],
      ],
      [
        ["101", "1410100010010001"],
        ["002", "1400200010010001"],
      ],
    ),
    // Other layers of the file are left alone.
    "conjunto_de_datos/14ent.dbf": dbase([["NOMGEO", 10]], [["Jalisco"]]),
  });
  const census = zipSync({
    "conjunto_de_datos/conjunto_de_datos_ageb_urbana_14_cpv2020.csv": new TextEncoder().encode(
      "ENTIDAD,MUN,LOC,AGEB,MZA,POBTOT\n14,101,0000,0000,000,687127\n14,101,0001,0010,001,42\n",
    ),
    "diccionario_datos/diccionario.csv": new TextEncoder().encode("not the table"),
  });
  const colonias = JSON.stringify({
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [ring(0, 0)] }, properties: { nombre: "Centro", municipio: 102 } }],
  });

  let server: Server;
  let base: string;
  let requests: string[];
  /** What the server answers, by path. Reset before each test, which may replace a source. */
  let files: Record<string, Uint8Array | string>;
  let cache: string;
  let urls: typeof defaultSourceUrls;

  beforeAll(async () => {
    server = createServer((request, response) => {
      requests.push(request.url ?? "");
      const body = files[request.url ?? ""];
      if (body === undefined) {
        response.writeHead(404, "Not Found").end();
      } else {
        response.writeHead(200).end(body);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    requests = [];
    files = { "/marco.zip": marco, "/census.zip": census, "/colonias.json": colonias };
    cache = join(await mkdtemp(join(tmpdir(), "initial-partition-")), "sources");
    urls = { marcoGeoestadistico: `${base}/marco.zip`, census: `${base}/census.zip`, colonias: `${base}/colonias.json` };
  });

  afterEach(async () => {
    await rm(join(cache, ".."), { recursive: true, force: true });
  });

  it("downloads every source and reads the metropolitan municipalities, blocks, population and colonias", async () => {
    const log: string[] = [];
    const sources = await fetchInitialPartitionSources(cache, urls, (message) => log.push(message));

    expect(sources.inegiSrid).toBe(6372);
    expect(sources.municipalities).toEqual([{ code: "14039", name: "Guadalajara", geometry: { type: "Polygon", coordinates: [ring(0, 0)] } }]);
    expect(sources.blocks).toEqual([{ key: "1410100010010001", geometry: { type: "Polygon", coordinates: [ring(0, 0)] } }]);
    expect(sources.blockPopulation).toEqual(new Map([["1410100010010001", 42]]));
    expect(sources.municipalityPopulation).toEqual(new Map([["14101", 687127]]));
    expect(sources.colonias).toEqual([{ name: "Centro", imeplanMunicipality: 102, geometry: { type: "Polygon", coordinates: [ring(0, 0)] } }]);
    expect(requests).toEqual(["/marco.zip", "/census.zip", "/colonias.json"]);
    expect(log).toContain(`Downloading ${urls.census}`);
  });

  it("reads the attributes as Latin-1, as INEGI writes them", async () => {
    files["/marco.zip"] = zipSync({
      "conjunto_de_datos/14mun.shp": polygonShapefile([ring(0, 0)]),
      "conjunto_de_datos/14mun.dbf": dbase(
        [
          ["CVE_MUN", 3],
          ["CVEGEO", 5],
          ["NOMGEO", 40],
        ],
        [["098", "14098", "San Pedro Tlaquepaque, Jalisco: Ñ á"]],
      ),
      "conjunto_de_datos/14m.shp": polygonShapefile([]),
      "conjunto_de_datos/14m.dbf": dbase([["CVE_MUN", 3]], []),
    });
    const sources = await fetchInitialPartitionSources(cache, urls);
    expect(sources.municipalities.map((municipality) => municipality.name)).toEqual(["San Pedro Tlaquepaque, Jalisco: Ñ á"]);
  });

  it("uses what is already in the cache, and downloads again once the cache is cleared", async () => {
    await fetchInitialPartitionSources(cache, urls);
    const log: string[] = [];
    await fetchInitialPartitionSources(cache, urls, (message) => log.push(message));
    expect(requests).toHaveLength(3);
    expect(log.filter((message) => message.startsWith("Using the cached"))).toHaveLength(3);

    await clearSourceCache(cache);
    await fetchInitialPartitionSources(cache, urls);
    expect(requests).toHaveLength(6);
  });

  it("stops at a failed download and caches nothing for it, so the next load tries again", async () => {
    await expect(fetchInitialPartitionSources(cache, { ...urls, census: `${base}/missing.zip` })).rejects.toThrow(
      `Downloading ${base}/missing.zip failed: 404 Not Found`,
    );
    expect(await readdir(cache)).toEqual(["marco-geoestadistico-2020-14.zip"]);
  });

  it("says which layer the Marco Geoestadístico lacks", async () => {
    files["/marco.zip"] = zipSync({ "conjunto_de_datos/14mun.shp": polygonShapefile([]) });
    await expect(fetchInitialPartitionSources(cache, urls)).rejects.toThrow("has no layer 14mun");
  });

  it("refuses a census file without the results table", async () => {
    files["/census.zip"] = zipSync({ "diccionario_datos/diccionario.csv": new TextEncoder().encode("x") });
    await expect(fetchInitialPartitionSources(cache, urls)).rejects.toThrow("The census file has no results table.");
  });

  it("refuses an attribute that is not text where a key or name is expected", async () => {
    files["/marco.zip"] = zipSync({
      "conjunto_de_datos/14mun.shp": polygonShapefile([ring(0, 0)]),
      "conjunto_de_datos/14mun.dbf": dbase(
        [
          ["CVE_MUN", 3],
          ["CVEGEO", 5, "N"],
          ["NOMGEO", 10],
        ],
        [["039", "14039", "Guadalajara"]],
      ),
      "conjunto_de_datos/14m.shp": polygonShapefile([]),
      "conjunto_de_datos/14m.dbf": dbase([["CVE_MUN", 3]], []),
    });
    await expect(fetchInitialPartitionSources(cache, urls)).rejects.toThrow("Expected text in a source attribute, got 14039.");
  });
});

/** A polygon shapefile (.shp) with one single-ring polygon per ring given. */
function polygonShapefile(rings: number[][][]): Uint8Array {
  const records = rings.map((points, index) => {
    const content = new DataView(new ArrayBuffer(44 + 4 + points.length * 16));
    content.setInt32(0, 5, true);
    const xs = points.map(([x]) => x!);
    const ys = points.map(([, y]) => y!);
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((value, at) => content.setFloat64(4 + at * 8, value, true));
    content.setInt32(36, 1, true);
    content.setInt32(40, points.length, true);
    content.setInt32(44, 0, true);
    points.forEach(([x, y], at) => {
      content.setFloat64(48 + at * 16, x!, true);
      content.setFloat64(56 + at * 16, y!, true);
    });
    const header = new DataView(new ArrayBuffer(8));
    header.setInt32(0, index + 1);
    header.setInt32(4, content.byteLength / 2);
    return [new Uint8Array(header.buffer), new Uint8Array(content.buffer)];
  });
  const length = 100 + records.flat().reduce((sum, part) => sum + part.byteLength, 0);
  const header = new DataView(new ArrayBuffer(100));
  header.setInt32(0, 9994);
  header.setInt32(24, length / 2);
  header.setInt32(28, 1000, true);
  header.setInt32(32, 5, true);
  return concat([new Uint8Array(header.buffer), ...records.flat()]);
}

/** A dBASE III table (.dbf) in Latin-1, with character fields unless another type is given. */
function dbase(fields: [name: string, length: number, type?: "C" | "N"][], rows: string[][]): Uint8Array {
  const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
  const recordLength = 1 + fields.reduce((sum, [, length]) => sum + length, 0);
  const headerLength = 32 + fields.length * 32 + 1;
  const header = new DataView(new ArrayBuffer(headerLength));
  header.setUint8(0, 0x03);
  header.setUint32(4, rows.length, true);
  header.setUint16(8, headerLength, true);
  header.setUint16(10, recordLength, true);
  const bytes = new Uint8Array(header.buffer);
  fields.forEach(([name, length, type = "C"], at) => {
    bytes.set(latin1(name), 32 + at * 32);
    bytes[32 + at * 32 + 11] = type.charCodeAt(0);
    bytes[32 + at * 32 + 16] = length;
  });
  bytes[headerLength - 1] = 0x0d;
  const records = rows.map((row) => latin1(" " + fields.map(([, length], at) => (row[at] ?? "").padEnd(length).slice(0, length)).join("")));
  return concat([bytes, ...records, Uint8Array.of(0x1a)]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}
