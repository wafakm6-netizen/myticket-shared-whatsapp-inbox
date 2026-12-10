// "What's new" tour: the places in the inbox an announcement can point at. Each is found by its aria-label; when the
// element isn't on screen (a closed chat, the phone layout, a non-admin), the announcement shows as a card in the middle.
export type WhatsNewItem = { id: string; emoji: string; title: string; body: string; target: string; published_at: string }

export const WHATS_NEW_TARGETS: { id: string; label: string; selector: string }[] = [
  { id: 'none', label: 'بدون تحديد — بطاقة في وسط الشاشة', selector: '' },
  { id: 'new', label: 'زر + (محادثة جديدة / رسالة جماعية)', selector: '[aria-label="New conversation"]' },
  { id: 'search', label: 'البحث في المحادثات', selector: '[aria-label="Search conversations"]' },
  { id: 'followup', label: 'تبويب المتابعة ⏰', selector: '[aria-label="Follow up"]' },
  { id: 'templates', label: 'زر القوالب (داخل المحادثة)', selector: '[aria-label="Meta templates"]' },
  { id: 'replies', label: 'الردود الجاهزة', selector: '[aria-label="Saved replies"]' },
  { id: 'composer', label: 'خانة كتابة الرسالة', selector: '[aria-label="Message"]' },
  { id: 'tags', label: 'الوسوم (Tags)', selector: '[aria-label="Tags"]' },
  { id: 'team', label: 'الفريق', selector: '[aria-label="Team"]' },
  { id: 'settings', label: 'إعدادات مساحة العمل (للمشرفين)', selector: '[aria-label="Workspace settings"]' },
  { id: 'profile', label: 'قائمة الحساب (الصورة الشخصية)', selector: '[aria-label="Open agent menu"]' },
]
