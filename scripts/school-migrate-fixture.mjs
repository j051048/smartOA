// Windows recovery rehearsal has a fresh app user and no backup operator.
// Emit only the SQL for this isolated fixture. No database or credential input.
import {grants} from './school-grants.mjs'
import {scripts} from './school-migrate.mjs'

const app="'school_service'@'127.0.0.1'"
const rows=grants({action:'activate',conn:{db:'campus_schooltest'},accounts:[app]},scripts(),false)
console.log(rows.join('\n'))
