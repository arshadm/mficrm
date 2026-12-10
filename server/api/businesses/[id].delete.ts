import { idParam, isNotFound, prisma } from '../../db/prisma'
import { removeUpload } from '../../utils/files'

// Deletes a company and everything under it (the schema cascades), then the files of the attachments that went
// with it: its documents, timeline attachments and form-submission uploads.
export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  if (!session?.user) throw createError({ statusCode: 401, message: 'Unauthorized' })

  const id = idParam(event, 'id')
  const where = {
    OR: [
      { business_id: id },
      { interaction: { business_id: id } },
      { form_submission: { form_request: { business_id: id } } },
    ],
  }
  const before = await prisma.attachment.findMany({ where, select: { id: true, filename: true } })

  try {
    await prisma.business.delete({ where: { id } })
  } catch (err) {
    if (isNotFound(err)) throw createError({ statusCode: 404, message: 'Business not found' })
    throw err
  }

  // Only files whose rows are gone: anything the cascade didn't reach stays
  const kept = new Set((await prisma.attachment.findMany({ where: { id: { in: before.map(a => a.id) } }, select: { id: true } })).map(a => a.id))
  await Promise.all(before.filter(a => !kept.has(a.id)).map(a => removeUpload(a.filename)))
  return { success: true }
})
