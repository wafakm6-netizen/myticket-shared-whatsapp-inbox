// Files the team can attach to a chat (besides voice notes and template headers), with the type WhatsApp needs.
// Some browsers give no type for Office files, so the extension decides then.
const BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  pdf: 'application/pdf', txt: 'text/plain',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
export const ATTACHMENT_TYPES = new Set(Object.values(BY_EXTENSION))
export function attachmentType(name: string, type: string) {
  const declared = (type || '').split(';')[0].trim().toLowerCase()
  if (ATTACHMENT_TYPES.has(declared)) return declared
  return BY_EXTENSION[(name.split('.').pop() || '').toLowerCase()] ?? declared
}
// WhatsApp's limits: images 5 MB, documents 100 MB. Documents are capped lower here to keep uploads quick.
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const maxBytesFor = (mime: string) => (mime.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES)
// Vercel refuses request bodies over 4.5 MB, so bigger files go to storage first and the server picks them up there.
export const DIRECT_UPLOAD_LIMIT = 4 * 1024 * 1024
export const UPLOAD_BUCKET = 'whatsapp-media'
