# Xera HRIS

English | [Bahasa Indonesia](README.md)

A web-based HRIS/HRGA application for employees, attendance, payroll, recruitment, general affairs, and reporting.

## Screenshots

Real screenshots from the application with sample (demo) data.

### Web Dashboard

![Xera HRIS dashboard: digital attendance, presence, approval queue, remaining leave, total workforce](docs/screenshots/beranda-menu-utama.svg)

### Employee Documents and Letters

![Issued official document archive: employment certificates and assignment letters](docs/screenshots/menu-karyawan-absensi.svg)

### HR Analytics

![HR analytics: headcount by department, employee composition, attendance and leave trends](docs/screenshots/menu-payroll.svg)

### Employee Mobile Home

<img src="docs/screenshots/menu-ga-laporan.svg" alt="Employee mobile home: GPS clock-in attendance and onboarding" width="300">

### Android App (Flutter APK)

Real UI render of the Flutter employee app with sample data.

<img src="docs/screenshots/apk-login.svg" alt="Xera HR Android app login" width="300">
<img src="docs/screenshots/apk-beranda.svg" alt="Xera HR Android app home: GPS attendance, quick menu for leave, sick leave, team calendar, reimbursement, overtime, payslip, KPI" width="300">

## Key Features

- Employee data, positions, contracts, and documents
- Attendance, shifts/rosters, leave, permits, overtime, and visits
- Payroll, payslips, PPh 21 TER income tax, BPJS social security, loans, and journals
- Recruitment, interviews, psychometric tests, onboarding, and offboarding
- General affairs: assets, vehicles, vendors, letters, and approvals
- KPI, reports, exports, and audit logs
- Employee portal and mobile web view

## Running

Requires Node.js. Copy `.env.example` to `.env` on your own server, fill in the values, then run the backend server. Binary files in this repo are packed as `.b64`; restore them first with `bash scripts/restore-b64.sh`.

Honest note: this repo is a code snapshot for portfolio purposes. Real employee data, `.env`, backups, and uploads are not included. The former production server is currently inactive.

## License

Business/commercial license with mandatory reporting and copyright attribution. See [LICENSE](LICENSE). Any use, copying, modification, distribution, or commercial deployment must be reported to and approved in writing by the copyright holder, with copyright attribution retained.
