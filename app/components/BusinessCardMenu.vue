<script setup lang="ts">
import type { NextStep } from '~/shared/types'

interface Props {
  businessId: number
  businessName: string
  activeStep: NextStep | null
}

const props = defineProps<Props>()
const emit = defineEmits<{ updated: [], deleted: [id: number] }>()
const businessesStore = useBusinessesStore()

const open = ref(false)
const showSetStep = ref(false)
const menuRef = ref<HTMLElement | null>(null)

const form = reactive({ title: '', due_date: '', notes: '' })
const saving = ref(false)
const error = ref('')

async function handleCreate() {
  error.value = ''
  if (!form.title.trim() || !form.due_date) { error.value = 'Title and due date required'; return }
  saving.value = true
  try {
    await $fetch(`/api/businesses/${props.businessId}/next-steps`, {
      method: 'POST',
      body: { title: form.title, due_date: form.due_date, notes: form.notes || null },
    })
    Object.assign(form, { title: '', due_date: '', notes: '' })
    showSetStep.value = false
    open.value = false
    emit('updated')
  } catch (e: unknown) {
    error.value = (e as { data?: { message?: string } })?.data?.message || 'Failed'
  } finally {
    saving.value = false
  }
}

// Deleting removes the company for good (unlike Archive), as on the business page
const showDelete = ref(false)
const deleting = ref(false)
const deleteError = ref('')
async function handleDelete() {
  deleting.value = true
  deleteError.value = ''
  try {
    // The store drops the business from its list, so the card leaves the board
    await businessesStore.deleteBusiness(props.businessId)
    showDelete.value = false
    emit('deleted', props.businessId)
  } catch (e: unknown) {
    deleteError.value = (e as { data?: { message?: string } })?.data?.message || 'Could not delete the business'
  } finally {
    deleting.value = false
  }
}

// Close on outside click
function onDocumentClick(e: MouseEvent) {
  if (menuRef.value && !menuRef.value.contains(e.target as Node)) open.value = false
}
onMounted(() => document.addEventListener('click', onDocumentClick))
onUnmounted(() => document.removeEventListener('click', onDocumentClick))
</script>

<template>
  <div ref="menuRef" class="relative" @click.stop>
    <button
      class="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
      @click="open = !open"
    >
      <Icon name="lucide:more-horizontal" class="h-4 w-4" />
    </button>

    <div v-if="open" class="absolute right-0 top-full mt-1 w-48 bg-popover border rounded-md shadow-lg z-50 overflow-hidden">
      <NuxtLink
        :to="`/businesses/${businessId}?tab=next-steps`"
        class="flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors"
        @click="open = false"
      >
        <Icon name="lucide:target" class="h-4 w-4" />
        View Next Steps
      </NuxtLink>

      <button
        v-if="!activeStep"
        class="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left"
        @click="showSetStep = true; open = false"
      >
        <Icon name="lucide:plus-circle" class="h-4 w-4" />
        Set Next Step
      </button>

      <div v-if="activeStep" class="px-3 py-2 text-xs text-muted-foreground border-t">
        <p class="font-medium text-foreground truncate">{{ activeStep.title }}</p>
        <p>Due: {{ activeStep.due_date }}</p>
      </div>

      <NuxtLink
        :to="`/businesses/${businessId}`"
        class="flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors border-t"
        @click="open = false"
      >
        <Icon name="lucide:external-link" class="h-4 w-4" />
        Open Business
      </NuxtLink>

      <button
        class="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left text-destructive border-t"
        data-test="card-delete-business"
        @click="deleteError = ''; showDelete = true; open = false"
      >
        <Icon name="lucide:trash-2" class="h-4 w-4" />
        Delete Business
      </button>
    </div>

    <Modal :open="showDelete" title="Delete business" size="sm" @close="showDelete = false">
      <div class="p-6 space-y-3 text-sm">
        <p>Delete <strong>{{ businessName }}</strong> permanently?</p>
        <p class="text-muted-foreground">
          Its documents, timeline, next steps, notes, chats and form links go too. This can't be undone.
          To keep the record but take it off the pipeline, archive it or move it to Rejected instead.
        </p>
        <p v-if="deleteError" class="text-destructive">{{ deleteError }}</p>
        <div class="flex justify-end gap-2 pt-2">
          <Button variant="outline" size="sm" :disabled="deleting" @click="showDelete = false">Cancel</Button>
          <Button variant="destructive" size="sm" :disabled="deleting" data-test="card-confirm-delete" @click="handleDelete">
            <Icon v-if="deleting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Delete
          </Button>
        </div>
      </div>
    </Modal>

    <!-- Quick set-step form modal -->
    <Modal :open="showSetStep" title="Set Next Step" @close="showSetStep = false">
      <div class="p-6 space-y-3">
        <p class="text-sm text-muted-foreground">For: <strong>{{ businessName }}</strong></p>
        <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
        <FormField label="Title" required>
          <Input v-model="form.title" placeholder="What needs to happen?" />
        </FormField>
        <FormField label="Due Date" required>
          <Input v-model="form.due_date" type="date" />
        </FormField>
        <FormField label="Notes">
          <Textarea v-model="form.notes" :rows="2" placeholder="Context..." />
        </FormField>
        <div class="flex gap-2">
          <Button :loading="saving" @click="handleCreate">Save</Button>
          <Button variant="outline" @click="showSetStep = false">Cancel</Button>
        </div>
      </div>
    </Modal>
  </div>
</template>
