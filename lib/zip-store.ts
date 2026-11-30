export type ZipTextFile = {
  filename: string;
  content: string;
};

const encoder = new TextEncoder();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/**
 * Creates a standards-compliant ZIP using STORE (no compression).
 * Keeping this tiny avoids a browser dependency; JSON/CSV are already
 * compact enough for the monthly offline Python workflow.
 */
export function createStoredZip(files: ZipTextFile[]): Blob {
  if (files.length > 0xffff) throw new Error("ZIP_TOO_MANY_FILES");
  const now = dosDateTime(new Date());
  const prepared = files.map((file) => {
    const name = encoder.encode(file.filename.replace(/\\\\/g, "/"));
    const data = encoder.encode(file.content);
    if (name.length > 0xffff) throw new Error("ZIP_FILENAME_TOO_LONG");
    return { name, data, crc: crc32(data) };
  });

  const localSize = prepared.reduce((sum, file) => sum + 30 + file.name.length + file.data.length, 0);
  const centralSize = prepared.reduce((sum, file) => sum + 46 + file.name.length, 0);
  const totalSize = localSize + centralSize + 22;
  if (totalSize > 0xffffffff) throw new Error("ZIP_TOO_LARGE");

  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);
  let offset = 0;
  const centralRecords: Array<{ file: typeof prepared[number]; offset: number }> = [];

  for (const file of prepared) {
    const localOffset = offset;
    centralRecords.push({ file, offset: localOffset });
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true);
    view.setUint16(offset + 6, 0x0800, true);
    view.setUint16(offset + 8, 0, true);
    view.setUint16(offset + 10, now.time, true);
    view.setUint16(offset + 12, now.date, true);
    view.setUint32(offset + 14, file.crc, true);
    view.setUint32(offset + 18, file.data.length, true);
    view.setUint32(offset + 22, file.data.length, true);
    view.setUint16(offset + 26, file.name.length, true);
    view.setUint16(offset + 28, 0, true);
    offset += 30;
    output.set(file.name, offset);
    offset += file.name.length;
    output.set(file.data, offset);
    offset += file.data.length;
  }

  const centralOffset = offset;
  for (const record of centralRecords) {
    const { file } = record;
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true);
    view.setUint16(offset + 6, 20, true);
    view.setUint16(offset + 8, 0x0800, true);
    view.setUint16(offset + 10, 0, true);
    view.setUint16(offset + 12, now.time, true);
    view.setUint16(offset + 14, now.date, true);
    view.setUint32(offset + 16, file.crc, true);
    view.setUint32(offset + 20, file.data.length, true);
    view.setUint32(offset + 24, file.data.length, true);
    view.setUint16(offset + 28, file.name.length, true);
    view.setUint16(offset + 30, 0, true);
    view.setUint16(offset + 32, 0, true);
    view.setUint16(offset + 34, 0, true);
    view.setUint16(offset + 36, 0, true);
    view.setUint32(offset + 38, 0, true);
    view.setUint32(offset + 42, record.offset, true);
    offset += 46;
    output.set(file.name, offset);
    offset += file.name.length;
  }

  const centralLength = offset - centralOffset;
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralLength, true);
  view.setUint32(offset + 16, centralOffset, true);
  view.setUint16(offset + 20, 0, true);

  return new Blob([output.buffer as ArrayBuffer], { type: "application/zip" });
}
