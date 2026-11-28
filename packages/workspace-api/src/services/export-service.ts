import type { Router, Response } from 'express';
import {
  BorderStyle,
  Document,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { imageSize } from 'image-size';
import { marked } from 'marked';
import { z } from 'zod';
import { parseMarkdownTableCells } from '@librechat/workspace-core';
import { getWorkspacePrisma } from '@librechat/workspace-db';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

export interface ExportableCanvasInput {
  title: string;
  blocks: Array<{
    id: string;
    blockType: string;
    canonicalText: string;
    imageBytes?: Uint8Array;
    citations: Array<{
      cellPath?: string | null;
      title: string;
      url?: string | null;
      excerpt: string;
      engineTag?: string | null;
      supportStatus: string;
    }>;
  }>;
}

function mapSupportedDocxImageType(
  rawType: string | undefined,
): 'png' | 'jpg' | 'gif' | 'bmp' | null {
  switch ((rawType ?? '').toLowerCase()) {
    case 'png':
      return 'png';
    case 'jpg':
    case 'jpeg':
      return 'jpg';
    case 'gif':
      return 'gif';
    case 'bmp':
      return 'bmp';
    default:
      return null;
  }
}

/**
 * Open-source MIT `.docx` builder (`docx` v9).
 * Strictly enforces Compatibility Guardrail #10:
 * 1. Every `TableCell` always contains at least `[new Paragraph('')]` (never empty `children: []`).
 * 2. Images are inspected via `image-size` for `{ width, height, type }` before `ImageRun`.
 * 3. Every `EvidenceLink` produces a native Word footnote (`Document({ footnotes })` + `FootnoteReferenceRun`).
 */
export async function buildCanvasDocxBuffer(input: ExportableCanvasInput): Promise<Buffer> {
  const footnotes: Record<
    number,
    {
      children: Paragraph[];
    }
  > = {};
  let nextFootnoteId = 1;

  const registerCitationFootnote = (
    cit: ExportableCanvasInput['blocks'][number]['citations'][number],
  ): number => {
    const id = nextFootnoteId++;
    const metaParts = [
      cit.title,
      cit.url ? `(${cit.url})` : null,
      cit.engineTag ? `[${cit.engineTag}]` : null,
      `Status: ${cit.supportStatus}`,
      `Excerpt: "${cit.excerpt.slice(0, 260)}"`,
    ].filter(Boolean);

    footnotes[id] = {
      children: [new Paragraph({ children: [new TextRun(metaParts.join(' — '))] })],
    };
    return id;
  };

  const docChildren: Array<Paragraph | Table> = [
    new Paragraph({
      text: input.title,
      heading: HeadingLevel.HEADING_1,
    }),
  ];

  for (const block of input.blocks) {
    if (block.imageBytes && block.imageBytes.byteLength > 0) {
      const dims = imageSize(block.imageBytes);
      const imgType = mapSupportedDocxImageType(dims.type);
      if (imgType && dims.width && dims.height) {
        const maxWidth = 520;
        const scale = dims.width > maxWidth ? maxWidth / dims.width : 1;
        docChildren.push(
          new Paragraph({
            children: [
              new ImageRun({
                type: imgType,
                data: block.imageBytes,
                transformation: {
                  width: Math.max(1, Math.round(dims.width * scale)),
                  height: Math.max(1, Math.round(dims.height * scale)),
                },
              }),
            ],
          }),
        );
        continue;
      }
    }

    if (block.blockType === 'table') {
      const parsedTable = parseMarkdownTableCells(block.canonicalText);
      if (parsedTable && parsedTable.headers.length > 0) {
        const cellCitations = new Map<string, number[]>();
        for (const cit of block.citations) {
          const fnId = registerCitationFootnote(cit);
          const key = cit.cellPath || '__table__';
          const list = cellCitations.get(key) ?? [];
          list.push(fnId);
          cellCitations.set(key, list);
        }

        const headerRow = new TableRow({
          tableHeader: true,
          children: parsedTable.headers.map(
            (headerText) =>
              new TableCell({
                // Guardrail #10: Always non-empty Paragraph inside TableCell!
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: headerText || ' ', bold: true })],
                  }),
                ],
              }),
          ),
        });

        const dataRows = parsedTable.rows.map(
          (row, rIdx) =>
            new TableRow({
              children: parsedTable.headers.map((_, cIdx) => {
                const cellVal = row[cIdx] ?? '';
                const coord = `r${rIdx}c${cIdx}`;
                const fnIds = [
                  ...(cellCitations.get(coord) ?? []),
                  ...(rIdx === 0 && cIdx === 0 ? (cellCitations.get('__table__') ?? []) : []),
                ];
                const runs: Array<TextRun | FootnoteReferenceRun> = [new TextRun(cellVal)];
                for (const fnId of fnIds) {
                  runs.push(new FootnoteReferenceRun(fnId));
                }
                return new TableCell({
                  // Guardrail #10: Never empty children array on TableCell!
                  children: [
                    new Paragraph({ children: runs.length > 0 ? runs : [new TextRun('')] }),
                  ],
                });
              }),
            }),
        );

        docChildren.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: {
              top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            },
            rows: [headerRow, ...dataRows],
          }),
        );
        docChildren.push(new Paragraph(''));
        continue;
      }
    }

    const runs: Array<TextRun | FootnoteReferenceRun> = [new TextRun(block.canonicalText)];
    for (const cit of block.citations) {
      const fnId = registerCitationFootnote(cit);
      runs.push(new FootnoteReferenceRun(fnId));
    }

    docChildren.push(
      new Paragraph({
        ...(block.blockType === 'heading' ? { heading: HeadingLevel.HEADING_2 } : {}),
        ...(block.blockType === 'list_item' ? { bullet: { level: 0 } } : {}),
        children: runs,
      }),
    );
  }

  const doc = new Document({
    footnotes,
    sections: [
      {
        children: docChildren,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

export function buildCanvasMarkdownExport(input: ExportableCanvasInput): string {
  const lines: string[] = [`# ${input.title}`, ''];
  const footnotes: string[] = [];
  let fnCounter = 1;

  for (const block of input.blocks) {
    const fnMarkers: string[] = [];
    for (const cit of block.citations) {
      const idx = fnCounter++;
      fnMarkers.push(`[^${idx}]`);
      footnotes.push(
        `[^${idx}]: **${cit.title}**${cit.url ? ` — ${cit.url}` : ''} (${cit.supportStatus}): "${cit.excerpt.replace(/\s+/g, ' ').slice(0, 220)}"`,
      );
    }

    if (block.blockType === 'heading') {
      lines.push(`## ${block.canonicalText}${fnMarkers.join('')}`, '');
    } else if (block.blockType === 'list_item') {
      lines.push(`- ${block.canonicalText}${fnMarkers.join('')}`, '');
    } else if (block.blockType === 'blockquote') {
      lines.push(`> ${block.canonicalText}${fnMarkers.join('')}`, '');
    } else if (block.blockType === 'table') {
      lines.push(block.canonicalText);
      if (fnMarkers.length > 0) {
        lines.push('', `Sources: ${fnMarkers.join(' ')}`);
      }
      lines.push('');
    } else {
      lines.push(`${block.canonicalText}${fnMarkers.join('')}`, '');
    }
  }

  if (footnotes.length > 0) {
    lines.push('---', '## Evidence & Provenance Appendix', '', ...footnotes);
  }

  return lines.join('\n');
}

export async function buildCanvasHtmlAndPdf(
  input: ExportableCanvasInput,
): Promise<{ html: string; pdfBuffer: Buffer | null }> {
  const md = buildCanvasMarkdownExport(input);
  const renderedBody = await marked.parse(md);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${input.title.replace(/[<>&"]/g, '')}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; line-height: 1.6; max-width: 820px; margin: 32px auto; padding: 0 24px; }
    h1 { font-size: 24px; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px; }
    h2 { font-size: 18px; margin-top: 24px; color: #1e293b; }
    table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
    th { background: #f8fafc; font-weight: 600; }
    blockquote { border-left: 3px solid #64748b; margin: 12px 0; padding-left: 12px; color: #334155; }
  </style>
</head>
<body>
${renderedBody}
</body>
</html>`;

  try {
    // Dynamic import so unit tests run fast without launching Chromium unless PDF is requested
    const pw = await import('playwright-core').catch(() => null);
    if (!pw?.chromium) {
      return { html, pdfBuffer: null };
    }
    const browser = await pw.chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'networkidle' });
      const pdfBytes = await page.pdf({
        format: 'Letter',
        printBackground: true,
        margin: { top: '0.6in', bottom: '0.6in', left: '0.6in', right: '0.6in' },
      });
      return { html, pdfBuffer: Buffer.from(pdfBytes) };
    } finally {
      await browser.close();
    }
  } catch {
    return { html, pdfBuffer: null };
  }
}

export function mountExportRoutes(router: Router, deps: LibreChatBridgeDeps): void {
  router.post(
    '/canvases/:canvasId/export',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        format: z.enum(['docx', 'markdown', 'pdf', 'html']).default('docx'),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid export format' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const canvas = await prisma.canvasDocument.findFirst({
          where: { id: String(req.params.canvasId), userId },
          include: {
            blocks: {
              orderBy: { orderIndex: 'asc' },
              include: {
                evidenceLinks: {
                  include: { evidenceItem: true },
                },
              },
            },
          },
        });
        if (!canvas) {
          res.status(404).json({ error: 'Canvas not found' });
          return;
        }

        const exportInput: ExportableCanvasInput = {
          title: canvas.title,
          blocks: canvas.blocks.map((b) => ({
            id: b.id,
            blockType: b.blockType,
            canonicalText: b.canonicalText,
            citations: b.evidenceLinks.map((lnk) => ({
              cellPath: lnk.cellPath,
              title: lnk.evidenceItem.title,
              url: lnk.evidenceItem.url,
              excerpt: lnk.evidenceItem.excerpt,
              engineTag: lnk.evidenceItem.engineTag,
              supportStatus: lnk.evidenceItem.supportStatus,
            })),
          })),
        };

        const safeSlug =
          canvas.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'deliverable';

        if (parsed.data.format === 'markdown') {
          const md = buildCanvasMarkdownExport(exportInput);
          res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.md"`);
          res.status(200).send(md);
          return;
        }

        if (parsed.data.format === 'docx') {
          const buf = await buildCanvasDocxBuffer(exportInput);
          res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          );
          res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.docx"`);
          res.status(200).send(buf);
          return;
        }

        const { html, pdfBuffer } = await buildCanvasHtmlAndPdf(exportInput);
        if (parsed.data.format === 'pdf' && pdfBuffer) {
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.pdf"`);
          res.status(200).send(pdfBuffer);
          return;
        }

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.html"`);
        res.status(200).send(html);
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /canvases/:canvasId/export error:', error);
        res.status(500).json({ error: 'Failed to export deliverable' });
      }
    },
  );
}
