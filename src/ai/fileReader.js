/**
 * Local file reader for announcements (.txt, .eml, .md, .pdf, images).
 * Keeps processing inside the browser; images are converted to base64 for
 * vision-capable LLMs when configured.
 */

export async function readUploadedFile(file) {
  if (!file) return { text: '', imageDataUrl: null, info: '' };

  const name = file.name || 'file';
  const type = (file.type || '').toLowerCase();
  const ext = name.split('.').pop()?.toLowerCase() || '';

  // Plain text / Markdown / Email (.eml)
  if (
    type.startsWith('text/') ||
    ['txt', 'md', 'eml', 'csv', 'json'].includes(ext)
  ) {
    const raw = await file.text();
    const cleaned = ext === 'eml' ? stripEmailHeaders(raw) : raw;
    return {
      text: cleaned,
      imageDataUrl: null,
      info: `Loaded text from ${name} (${cleaned.length.toLocaleString()} chars).`,
    };
  }

  // Image screenshots (for vision-capable LLMs or OCR fallback)
  if (type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    const imageDataUrl = await readAsDataURL(file);
    return {
      text: '',
      imageDataUrl,
      info: `Attached image ${name}. Vision-capable AI providers (Gemini, OpenAI, Claude) can read this directly; for Local Rules, paste any key text alongside it.`,
    };
  }

  // PDF documents
  if (type === 'application/pdf' || ext === 'pdf') {
    const arrayBuffer = await file.arrayBuffer();
    // Try lightweight offline PDF text extraction first
    const extracted = extractTextFromPDFBuffer(arrayBuffer);
    if (extracted.trim().length > 40) {
      return {
        text: extracted,
        imageDataUrl: null,
        info: `Extracted ${extracted.length.toLocaleString()} chars locally from ${name}.`,
      };
    }

    // Optional: try pdf.js via CDN only if browser is online
    if (navigator.onLine) {
      try {
        const pdfText = await tryExtractPDFViaCDN(arrayBuffer);
        if (pdfText.trim().length > 0) {
          return {
            text: pdfText,
            imageDataUrl: null,
            info: `Extracted ${pdfText.length.toLocaleString()} chars from PDF ${name}.`,
          };
        }
      } catch {
        // Fall through to helpful message
      }
    }

    return {
      text: extracted,
      imageDataUrl: null,
      info: `Could not fully decode compressed/scanned PDF ${name} offline. Paste the text from the PDF or use a vision-capable provider.`,
    };
  }

  // Generic fallback
  try {
    const text = await file.text();
    return { text, imageDataUrl: null, info: `Loaded ${name}.` };
  } catch {
    return { text: '', imageDataUrl: null, info: `Unsupported file format: ${name}.` };
  }
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function stripEmailHeaders(raw) {
  const parts = raw.split(/\r?\n\r?\n/);
  if (parts.length <= 1) return raw;
  const headerBlock = parts[0];
  const subjectMatch = headerBlock.match(/^Subject:\s*(.+)$/im);
  const body = parts.slice(1).join('\n\n').trim();
  return subjectMatch ? `${subjectMatch[1].trim()}\n\n${body}` : body;
}

/**
 * Simple zero-dependency extractor for uncompressed PDF text strings.
 */
function extractTextFromPDFBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const raw = new TextDecoder('latin1').decode(bytes);
  const chunks = [];
  const tjMatches = raw.match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g) || [];
  for (const m of tjMatches) {
    const inner = m.slice(1, m.lastIndexOf(')'));
    const clean = inner
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, ' ')
      .replace(/\\t/g, ' ')
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')');
    if (/[a-zA-Z0-9]{2,}/.test(clean)) chunks.push(clean);
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
}

async function tryExtractPDFViaCDN(arrayBuffer) {
  const pdfjsLib = await import(
    /* @vite-ignore */ 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs'
  );
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs';
  const doc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages = [];
  const maxPages = Math.min(doc.numPages, 12);
  for (let i = 1; i <= maxPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str).join(' '));
  }
  return pages.join('\n\n');
}
