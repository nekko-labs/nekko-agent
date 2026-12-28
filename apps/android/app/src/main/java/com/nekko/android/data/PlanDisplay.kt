package com.nekko.android.data

import com.nekko.android.R

/** Where the plan line starts: unfolded, folded (the default, and what a retired `one` reads as) or not shown. */
enum class PlanDisplay(val label: Int) {
    FULL(R.string.plan_display_full), BALANCED(R.string.plan_display_balanced), HIDDEN(R.string.plan_display_hidden);

    companion object { val KEY = PhonePrefs.enum("planDisplay", BALANCED) }
}
