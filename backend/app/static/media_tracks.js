(() => {
  const LANGUAGE_LABELS = {
    uk: {
      und: "Невідома мова",
      eng: "Англійська",
      en: "Англійська",
      ukr: "Українська",
      uk: "Українська",
      rus: "Російська",
      ru: "Російська",
      pol: "Польська",
      deu: "Німецька",
      ger: "Німецька",
      fra: "Французька",
      fre: "Французька",
      spa: "Іспанська",
      ita: "Італійська",
      jpn: "Японська",
      kor: "Корейська",
      zho: "Китайська",
      chi: "Китайська",
    },
    en: {
      und: "Unknown language",
      eng: "English",
      en: "English",
      ukr: "Ukrainian",
      uk: "Ukrainian",
      rus: "Russian",
      ru: "Russian",
      pol: "Polish",
      deu: "German",
      ger: "German",
      fra: "French",
      fre: "French",
      spa: "Spanish",
      ita: "Italian",
      jpn: "Japanese",
      kor: "Korean",
      zho: "Chinese",
      chi: "Chinese",
    },
  };

  function languageLabel(code, uiLanguage) {
    const normalized = String(code || "und").toLowerCase();
    return LANGUAGE_LABELS[uiLanguage]?.[normalized] || LANGUAGE_LABELS.en[normalized] || normalized;
  }

  function trackLabel(track, index, uiLanguage) {
    const parts = [];
    if (track.name) parts.push(track.name);
    const language = languageLabel(track.language, uiLanguage);
    if (!track.name || language !== track.name) parts.push(language);
    return parts.join(" · ") || `${index + 1}`;
  }

  async function readBytes(file, start, length) {
    if (length <= 0) return new Uint8Array(0);
    return new Uint8Array(await file.slice(start, start + length).arrayBuffer());
  }

  function readUint32(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  }

  function readUint64(bytes, offset) {
    return readUint32(bytes, offset) * 2 ** 32 + readUint32(bytes, offset + 4);
  }

  function fourCc(bytes, offset) {
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  }

  function decodeText(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder("utf-16le").decode(bytes.subarray(2));
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function cleanSubtitleText(text) {
    return String(text || "")
      .replace(/\{[^}]*\}/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/\\N/g, "\n")
      .replace(/\r/g, "")
      .trim();
  }

  async function* iterateMp4Boxes(file, start, end) {
    let offset = start;
    while (offset + 8 <= end) {
      const header = await readBytes(file, offset, 16);
      if (header.length < 8) return;
      let size = readUint32(header, 0);
      const type = fourCc(header, 4);
      let headerSize = 8;
      if (size === 1) {
        if (header.length < 16) return;
        size = readUint64(header, 8);
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize) return;
      yield { type, start: offset, size, headerSize, contentStart: offset + headerSize, contentEnd: offset + size };
      offset += size;
    }
  }

  async function findMp4Box(file, start, end, wantedType) {
    for await (const box of iterateMp4Boxes(file, start, end)) {
      if (box.type === wantedType) return box;
    }
    return null;
  }

  function parseMdhd(bytes) {
    const version = bytes[0];
    if (version === 1) {
      return {
        timescale: readUint32(bytes, 20),
        language: decodeMp4Language((bytes[32] << 8) | bytes[33]),
      };
    }
    return {
      timescale: readUint32(bytes, 12),
      language: decodeMp4Language((bytes[20] << 8) | bytes[21]),
    };
  }

  function decodeMp4Language(packed) {
    const chars = [
      ((packed >> 10) & 0x1f) + 0x60,
      ((packed >> 5) & 0x1f) + 0x60,
      (packed & 0x1f) + 0x60,
    ];
    return String.fromCharCode(...chars);
  }

  function parseStts(bytes) {
    const entryCount = readUint32(bytes, 4);
    const entries = [];
    let offset = 8;
    for (let index = 0; index < entryCount; index += 1) {
      entries.push({
        sampleCount: readUint32(bytes, offset),
        sampleDelta: readUint32(bytes, offset + 4),
      });
      offset += 8;
    }
    return entries;
  }

  function parseStsz(bytes) {
    const uniformSize = readUint32(bytes, 4);
    const sampleCount = readUint32(bytes, 8);
    if (uniformSize) return Array.from({ length: sampleCount }, () => uniformSize);
    const sizes = [];
    let offset = 12;
    for (let index = 0; index < sampleCount; index += 1) {
      sizes.push(readUint32(bytes, offset));
      offset += 4;
    }
    return sizes;
  }

  function parseStsc(bytes) {
    const entryCount = readUint32(bytes, 4);
    const entries = [];
    let offset = 8;
    for (let index = 0; index < entryCount; index += 1) {
      entries.push({
        firstChunk: readUint32(bytes, offset),
        samplesPerChunk: readUint32(bytes, offset + 4),
      });
      offset += 12;
    }
    return entries;
  }

  function parseChunkOffsets(bytes, isCo64) {
    const entryCount = readUint32(bytes, 4);
    const offsets = [];
    let offset = 8;
    for (let index = 0; index < entryCount; index += 1) {
      offsets.push(isCo64 ? readUint64(bytes, offset) : readUint32(bytes, offset));
      offset += isCo64 ? 8 : 4;
    }
    return offsets;
  }

  function buildSampleIndex(sampleSizes, chunkOffsets, stscEntries) {
    const samples = [];
    let sampleIndex = 0;
    for (let chunkIndex = 0; chunkIndex < chunkOffsets.length; chunkIndex += 1) {
      const chunkNumber = chunkIndex + 1;
      let samplesPerChunk = stscEntries[0]?.samplesPerChunk || 0;
      for (const entry of stscEntries) {
        if (entry.firstChunk <= chunkNumber) samplesPerChunk = entry.samplesPerChunk;
      }
      let offset = chunkOffsets[chunkIndex];
      for (let index = 0; index < samplesPerChunk && sampleIndex < sampleSizes.length; index += 1) {
        samples.push({ offset, size: sampleSizes[sampleIndex] });
        offset += sampleSizes[sampleIndex];
        sampleIndex += 1;
      }
    }
    return samples;
  }

  function sampleTimes(sttsEntries, timescale) {
    const times = [];
    let current = 0;
    for (const entry of sttsEntries) {
      for (let index = 0; index < entry.sampleCount; index += 1) {
        times.push({
          start: current / timescale,
          end: (current + entry.sampleDelta) / timescale,
        });
        current += entry.sampleDelta;
      }
    }
    return times;
  }

  function parseTx3gSample(bytes) {
    if (bytes.length < 2) return "";
    const textLength = (bytes[0] << 8) | bytes[1];
    return cleanSubtitleText(decodeText(bytes.subarray(2, 2 + textLength)));
  }

  async function readMp4Track(file, trakBox) {
    const mdia = await findMp4Box(file, trakBox.contentStart, trakBox.contentEnd, "mdia");
    if (!mdia) return null;
    const hdlr = await findMp4Box(file, mdia.contentStart, mdia.contentEnd, "hdlr");
    const mdhd = await findMp4Box(file, mdia.contentStart, mdia.contentEnd, "mdhd");
    const minf = await findMp4Box(file, mdia.contentStart, mdia.contentEnd, "minf");
    if (!hdlr || !mdhd || !minf) return null;
    const hdlrBytes = await readBytes(file, hdlr.contentStart, hdlr.contentEnd - hdlr.contentStart);
    const handler = fourCc(hdlrBytes, 8);
    const mdhdBytes = await readBytes(file, mdhd.contentStart, mdhd.contentEnd - mdhd.contentStart);
    const mediaHeader = parseMdhd(mdhdBytes);
    const stbl = await findMp4Box(file, minf.contentStart, minf.contentEnd, "stbl");
    if (!stbl) return null;
    const stsd = await findMp4Box(file, stbl.contentStart, stbl.contentEnd, "stsd");
    let codec = "";
    if (stsd) {
      const stsdBytes = await readBytes(file, stsd.contentStart, Math.min(16, stsd.contentEnd - stsd.contentStart));
      if (stsdBytes.length >= 16) codec = fourCc(stsdBytes, 12);
    }
    return { handler, codec, mediaHeader, stbl };
  }

  async function extractMp4SubtitleCues(file, track) {
    const sttsBox = await findMp4Box(file, track.stbl.contentStart, track.stbl.contentEnd, "stts");
    const stszBox = await findMp4Box(file, track.stbl.contentStart, track.stbl.contentEnd, "stsz");
    const stscBox = await findMp4Box(file, track.stbl.contentStart, track.stbl.contentEnd, "stsc");
    const stcoBox = await findMp4Box(file, track.stbl.contentStart, track.stbl.contentEnd, "stco");
    const co64Box = await findMp4Box(file, track.stbl.contentStart, track.stbl.contentEnd, "co64");
    if (!sttsBox || !stszBox || !stscBox || (!stcoBox && !co64Box)) return [];

    const stts = parseStts(await readBytes(file, sttsBox.contentStart, sttsBox.contentEnd - sttsBox.contentStart));
    const sizes = parseStsz(await readBytes(file, stszBox.contentStart, stszBox.contentEnd - stszBox.contentStart));
    const stsc = parseStsc(await readBytes(file, stscBox.contentStart, stscBox.contentEnd - stscBox.contentStart));
    const offsets = co64Box
      ? parseChunkOffsets(await readBytes(file, co64Box.contentStart, co64Box.contentEnd - co64Box.contentStart), true)
      : parseChunkOffsets(await readBytes(file, stcoBox.contentStart, stcoBox.contentEnd - stcoBox.contentStart), false);
    const samples = buildSampleIndex(sizes, offsets, stsc);
    const times = sampleTimes(stts, track.mediaHeader.timescale || 1000);
    const cues = [];
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index];
      const payload = await readBytes(file, sample.offset, sample.size);
      const text = track.codec === "wvtt" ? cleanSubtitleText(decodeText(payload)) : parseTx3gSample(payload);
      if (!text) continue;
      cues.push({
        start: times[index]?.start || 0,
        end: times[index]?.end || (times[index]?.start || 0) + 2,
        text,
      });
    }
    return cues;
  }

  async function readMp4Subtitles(file) {
    const moov = await findMp4Box(file, 0, file.size, "moov");
    if (!moov) return [];
    const tracks = [];
    let subtitleIndex = 0;
    for await (const box of iterateMp4Boxes(file, moov.contentStart, moov.contentEnd)) {
      if (box.type !== "trak") continue;
      const track = await readMp4Track(file, box);
      if (!track) continue;
      if (!["sbtl", "text", "subt"].includes(track.handler)) continue;
      const cues = await extractMp4SubtitleCues(file, track);
      tracks.push({
        id: `mp4-sub-${subtitleIndex}`,
        language: track.mediaHeader.language || "und",
        name: "",
        codec: track.codec || "tx3g",
        cues,
        isSupported: cues.length > 0 || ["tx3g", "wvtt", "text"].includes(track.codec),
      });
      subtitleIndex += 1;
    }
    return tracks;
  }

  function readVint(bytes, offset) {
    const first = bytes[offset];
    if (!first) return null;
    let length = 1;
    let mask = 0x80;
    while (length <= 8 && (first & mask) === 0) {
      mask >>= 1;
      length += 1;
    }
    if (length > 8 || offset + length > bytes.length) return null;
    let value = first & (mask - 1);
    for (let index = 1; index < length; index += 1) {
      value = value * 256 + bytes[offset + index];
    }
    const unknown = value === 2 ** (7 * length) - 1;
    return { length, value, unknown };
  }

  async function readEbmlElement(file, offset, end) {
    const header = await readBytes(file, offset, 12);
    if (!header.length) return null;
    const id = readVint(header, 0);
    if (!id) return null;
    const size = readVint(header, id.length);
    if (!size) return null;
    const headerSize = id.length + size.length;
    const contentStart = offset + headerSize;
    const contentEnd = size.unknown ? end : contentStart + size.value;
    return {
      id: header.subarray(0, id.length).reduce((value, byte) => value * 256 + byte, 0),
      contentStart,
      contentEnd,
      nextOffset: contentEnd,
    };
  }

  const MKV_IDS = {
    segment: 0x18538067,
    tracks: 0x1654ae6b,
    trackEntry: 0xae,
    trackNumber: 0xd7,
    trackType: 0x83,
    codecId: 0x86,
    language: 0x22b59c,
    name: 0x536e,
    cluster: 0x1f43b675,
    timestamp: 0xe7,
    simpleBlock: 0xa3,
    blockGroup: 0xa0,
    block: 0xa1,
    blockDuration: 0x9b,
  };

  async function readMkvSubtitles(file) {
    let offset = 0;
    let segment = null;
    while (offset < file.size) {
      const element = await readEbmlElement(file, offset, file.size);
      if (!element) break;
      if (element.id === MKV_IDS.segment) {
        segment = element;
        break;
      }
      offset = element.nextOffset;
    }
    if (!segment) return [];

    const subtitleTracks = new Map();
    offset = segment.contentStart;
    while (offset < segment.contentEnd) {
      const element = await readEbmlElement(file, offset, segment.contentEnd);
      if (!element) break;
      if (element.id === MKV_IDS.tracks) {
        let trackOffset = element.contentStart;
        while (trackOffset < element.contentEnd) {
          const trackEntry = await readEbmlElement(file, trackOffset, element.contentEnd);
          if (!trackEntry) break;
          if (trackEntry.id === MKV_IDS.trackEntry) {
            const track = {
              number: 0,
              type: 0,
              codec: "",
              language: "und",
              name: "",
            };
            let fieldOffset = trackEntry.contentStart;
            while (fieldOffset < trackEntry.contentEnd) {
              const field = await readEbmlElement(file, fieldOffset, trackEntry.contentEnd);
              if (!field) break;
              const payload = await readBytes(file, field.contentStart, field.contentEnd - field.contentStart);
              if (field.id === MKV_IDS.trackNumber) track.number = payload[0] || 0;
              if (field.id === MKV_IDS.trackType) track.type = payload[0] || 0;
              if (field.id === MKV_IDS.codecId) track.codec = decodeText(payload);
              if (field.id === MKV_IDS.language) track.language = decodeText(payload) || "und";
              if (field.id === MKV_IDS.name) track.name = decodeText(payload);
              fieldOffset = field.nextOffset;
            }
            if (track.type === 0x11) {
              const isText = /S_TEXT\//.test(track.codec);
              subtitleTracks.set(track.number, {
                id: `mkv-sub-${track.number}`,
                language: track.language,
                name: track.name,
                codec: track.codec,
                cues: [],
                isSupported: isText,
              });
            }
          }
          trackOffset = trackEntry.nextOffset;
        }
      }
      offset = element.nextOffset;
    }

    if (![...subtitleTracks.values()].some((track) => track.isSupported)) {
      return [...subtitleTracks.values()];
    }

    offset = segment.contentStart;
    while (offset < segment.contentEnd) {
      const element = await readEbmlElement(file, offset, segment.contentEnd);
      if (!element) break;
      if (element.id === MKV_IDS.cluster) {
        let clusterTime = 0;
        let clusterOffset = element.contentStart;
        while (clusterOffset < element.contentEnd) {
          const child = await readEbmlElement(file, clusterOffset, element.contentEnd);
          if (!child) break;
          if (child.id === MKV_IDS.timestamp) {
            const payload = await readBytes(file, child.contentStart, child.contentEnd - child.contentStart);
            clusterTime = payload.reduce((value, byte) => value * 256 + byte, 0);
          } else if (child.id === MKV_IDS.simpleBlock || child.id === MKV_IDS.blockGroup) {
            let blockPayload = null;
            let durationMs = 3000;
            if (child.id === MKV_IDS.simpleBlock) {
              blockPayload = await readBytes(file, child.contentStart, child.contentEnd - child.contentStart);
            } else {
              let groupOffset = child.contentStart;
              while (groupOffset < child.contentEnd) {
                const groupChild = await readEbmlElement(file, groupOffset, child.contentEnd);
                if (!groupChild) break;
                if (groupChild.id === MKV_IDS.block) {
                  blockPayload = await readBytes(file, groupChild.contentStart, groupChild.contentEnd - groupChild.contentStart);
                }
                if (groupChild.id === MKV_IDS.blockDuration) {
                  const durationBytes = await readBytes(file, groupChild.contentStart, groupChild.contentEnd - groupChild.contentStart);
                  durationMs = durationBytes.reduce((value, byte) => value * 256 + byte, 0);
                }
                groupOffset = groupChild.nextOffset;
              }
            }
            if (blockPayload && blockPayload.length > 4) {
              const trackNumber = readVint(blockPayload, 0);
              const track = trackNumber ? subtitleTracks.get(trackNumber.value) : null;
              if (track?.isSupported) {
                const relative = (blockPayload[trackNumber.length] << 8) | blockPayload[trackNumber.length + 1];
                const signedRelative = relative > 0x7fff ? relative - 0x10000 : relative;
                const start = (clusterTime + signedRelative) / 1000;
                const textBytes = blockPayload.subarray(trackNumber.length + 3);
                const text = cleanSubtitleText(decodeText(textBytes));
                if (text) {
                  track.cues.push({ start, end: start + durationMs / 1000, text });
                }
              }
            }
          }
          clusterOffset = child.nextOffset;
        }
      }
      offset = element.nextOffset;
    }

    return [...subtitleTracks.values()];
  }

  async function listAudioTracks(file) {
    const mediabunny = window.Mediabunny;
    if (!mediabunny) return [];
    const input = new mediabunny.Input({
      formats: mediabunny.ALL_FORMATS,
      source: new mediabunny.BlobSource(file),
    });
    try {
      if (!(await input.canRead())) return [];
      const tracks = await input.getAudioTracks();
      const result = [];
      for (const [index, track] of tracks.entries()) {
        const disposition = await track.getDisposition();
        result.push({
          id: track.id,
          index,
          language: await track.getLanguageCode(),
          name: (await track.getName()) || "",
          codec: (await track.getCodec()) || "",
          isDefault: Boolean(disposition?.default || disposition?.primary || index === 0),
        });
      }
      return result;
    } finally {
      input.dispose?.();
    }
  }

  async function extractAudioTrackBlob(file, trackId) {
    const mediabunny = window.Mediabunny;
    if (!mediabunny) throw new Error("Media library is not ready.");
    const input = new mediabunny.Input({
      formats: mediabunny.ALL_FORMATS,
      source: new mediabunny.BlobSource(file),
    });
    const target = new mediabunny.BufferTarget();
    const output = new mediabunny.Output({
      format: new mediabunny.Mp4OutputFormat(),
      target,
    });
    try {
      const conversion = await mediabunny.Conversion.init({
        input,
        output,
        video: { discard: true },
        audio: (track) => (track.id === trackId ? {} : { discard: true }),
      });
      if (!conversion.isValid) {
        throw new Error("This audio track cannot be prepared in the browser.");
      }
      await conversion.execute();
      if (!target.buffer) throw new Error("Audio track extraction produced no data.");
      return new Blob([target.buffer], { type: "audio/mp4" });
    } finally {
      input.dispose?.();
    }
  }

  async function listSubtitleTracks(file) {
    const header = await readBytes(file, 0, 16);
    const isMp4 = header.length >= 8 && ["ftyp", "moov", "mdat", "free"].includes(fourCc(header, 4));
    const isMkv = header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
    if (isMp4) return readMp4Subtitles(file);
    if (isMkv) return readMkvSubtitles(file);
    return [];
  }

  function cueAtTime(cues, currentTime) {
    return cues.find((cue) => currentTime >= cue.start && currentTime < cue.end) || null;
  }

  window.WatchTogetherTracks = {
    languageLabel,
    trackLabel,
    listAudioTracks,
    extractAudioTrackBlob,
    listSubtitleTracks,
    cueAtTime,
  };
})();
