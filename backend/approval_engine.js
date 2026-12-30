// Multi-Level Approval Engine for XeraHR
// Supports dynamic multi-stage approvals: e.g., SPV -> MANAGER -> HR / FINANCE

class ApprovalEngine {
  constructor(db) {
    this.db = db;
  }

  // Human-readable title for an approver role.
  roleTitleFor(role) {
    return {
      SPV: 'Supervisor / Team Lead',
      MANAGER: 'Department Manager',
      HR: 'HR Head / Specialist',
      FINANCE: 'Finance Department',
      DIRECTOR: 'Director / VP',
      SUPERADMIN: 'Superadmin'
    }[role] || role;
  }

  // Define approval workflow based on request type.
  // A custom active flow in the approval_flows collection (managed from the
  // Approval module) takes precedence; otherwise the legacy behavior below
  // applies exactly as before.
  getWorkflowConfig(type, amount = 0) {
    const custom = this.db.findOne('approval_flows', f => f.requestType === type && f.active);
    if (custom && Array.isArray(custom.steps) && custom.steps.length > 0) {
      return custom.steps.map((s, i) => ({
        level: i + 1,
        kind: s.kind === 'SUPERVISOR' ? 'SUPERVISOR' : 'ROLE',
        role: s.kind === 'SUPERVISOR' ? 'SPV' : s.role,
        title: s.kind === 'SUPERVISOR' ? 'Atasan Langsung' : this.roleTitleFor(s.role)
      }));
    }
    if (type === 'PERMISSION') {
      // Izin / sakit: alur lebih pendek (SPV -> HR) dan tidak memotong cuti.
      return [
        { level: 1, role: 'SPV', title: 'Supervisor / Team Lead' },
        { level: 2, role: 'HR', title: 'HR Head / Specialist' }
      ];
    } else if (type === 'LEAVE') {
      return [
        { level: 1, role: 'SPV', title: 'Supervisor / Team Lead' },
        { level: 2, role: 'MANAGER', title: 'Department Manager' },
        { level: 3, role: 'HR', title: 'HR Head / Specialist' }
      ];
    } else if (type === 'REIMBURSEMENT' || type === 'CASH_ADVANCE' || type === 'SAVINGS_LOAN') {
      const stages = [
        { level: 1, role: 'MANAGER', title: 'Direct Manager' },
        { level: 2, role: 'FINANCE', title: 'Finance Department' }
      ];
      // For large amounts (> Rp 5.000.000), require Director approval
      if (amount > 5000000) {
        stages.push({ level: 3, role: 'DIRECTOR', title: 'Director / VP' });
      }
      return stages;
    } else if (type === 'GA_ITEM') {
      // Permintaan barang GA (B1b): atasan menyetujui kebutuhan,
      // HR/GA memenuhi dari stok. Pemenuhan stok terjadi di handler
      // approval final server.js (bukan di engine).
      return [
        { level: 1, role: 'SPV', title: 'Supervisor / Team Lead' },
        { level: 2, role: 'HR', title: 'HR Head / Specialist' }
      ];
    } else if (type === 'OVERTIME') {
      return [
        { level: 1, role: 'SPV', title: 'Supervisor' },
        { level: 2, role: 'HR', title: 'HR Operations' }
      ];
    } else if (type === 'CUSTOM_FORM') {
      // Form builder custom: tahapan default bila form tidak membawa tahapan
      // sendiri (server selalu membawa tahapan form, jadi cabang ini hanya
      // pengaman) — atasan langsung, lalu HR.
      return [
        { level: 1, role: 'SPV', title: 'Supervisor / Team Lead' },
        { level: 2, role: 'HR', title: 'HR Head / Specialist' }
      ];
    }
    // Default fallback
    return [
      { level: 1, role: 'SPV', title: 'Direct Supervisor' },
      { level: 2, role: 'HR', title: 'HR Manager' }
    ];
  }

  // Create a new request with initialized multi-level pipeline
  // workflowStages (opsional, dipakai Form Builder): tahapan eksplisit dari
  // definisi form — 1 tahap = approval tunggal, >1 tahap = multi-level.
  // Bila diisi, tahapan ini MENGGANTIKAN workflow bawaan/custom flow untuk
  // request ini saja, supaya satu form punya satu sumber kebenaran approver.
  // Mesin approvalnya tetap sama (processStep, segregation of duties, log).
  createRequest({ employeeId, employeeName, department, type, subType = null, borrowLeave = false, title, details, amount = 0, startDate = null, endDate = null, leaveDays = 0, attachmentName = null, attachmentData = null, overtimeDate = null, overtimeHours = null, overtimeStart = null, overtimeEnd = null, overtimeRatePerHour = null, overtimeEstimate = null, workflowStages = null }) {
    let workflow;
    if (Array.isArray(workflowStages) && workflowStages.length > 0) {
      if (workflowStages.length > 6) throw new Error('Tahap approval maksimal 6.');
      workflow = workflowStages.map((s, i) => {
        if (s.kind === 'SUPERVISOR') return { level: i + 1, kind: 'SUPERVISOR', role: 'SPV', title: 'Atasan Langsung' };
        if (s.kind !== 'ROLE' || !['SPV', 'MANAGER', 'HR', 'FINANCE', 'DIRECTOR'].includes(s.role)) throw new Error('Role approver tidak valid.');
        return { level: i + 1, kind: 'ROLE', role: s.role, title: this.roleTitleFor(s.role) };
      });
    } else {
      workflow = this.getWorkflowConfig(type, amount);
    }

    const stages = workflow.map((w, index) => {
      const stage = {
        level: w.level,
        roleRequired: w.role,
        roleTitle: w.title,
        kind: w.kind || 'ROLE',
        personLocked: false,
        approverId: null,
        approverName: null,
        status: index === 0 ? 'PENDING' : 'WAITING', // 1st stage is pending, next are waiting
        actedBy: null,
        actedByName: null,
        actedAt: null,
        note: ''
      };
      // SUPERVISOR steps route to the requester's own direct supervisor
      // (employees.supervisorId). Falls back to the SPV role when unset.
      if (w.kind === 'SUPERVISOR') {
        const emp = this.db.findById('employees', employeeId);
        const sup = emp && emp.supervisorId ? this.db.findById('employees', emp.supervisorId) : null;
        if (sup) {
          stage.personLocked = true;
          stage.approverId = sup.id;
          stage.approverName = sup.name;
          stage.roleTitle = `Atasan Langsung (${sup.name})`;
        }
      }
      return stage;
    });

    // Hutang cuti wajib berakhir di HR: tambahkan tahap HR bila alur belum memuatnya.
    if (borrowLeave && stages.length && stages[stages.length - 1].roleRequired !== 'HR') {
      stages.push({ level: stages.length + 1, roleRequired: 'HR', roleTitle: 'HR Head / Specialist', kind: 'ROLE', personLocked: false, approverId: null, approverName: null, status: 'WAITING', actedBy: null, actedByName: null, actedAt: null, note: '' });
    }

    const newRequest = {
      employeeId,
      employeeName,
      department,
      type, // LEAVE, PERMISSION, REIMBURSEMENT, OVERTIME, ASSET
      subType, // keperluan di dalam Cuti & Izin (CUTI_TAHUNAN, SAKIT, MELAHIRKAN, ...)
      title,
      details,
      amount,
      overtimeDate, // tanggal lembur terstruktur (fitur #3) — null untuk tipe lain/format lama
      overtimeHours, // durasi lembur (jam) — dipakai hitung upah lembur otomatis
      overtimeStart, // jam mulai lembur (HH:MM) — null bila format lama
      overtimeEnd, // jam selesai lembur (HH:MM) — null bila format lama
      overtimeRatePerHour, // snapshot tarif jabatan HR saat pengajuan — null bila belum diatur
      overtimeEstimate, // estimasi nominal (jam x tarif) — null bila tanpa tarif
      startDate,
      endDate,
      leaveDays,
      attachmentName,
      attachmentData,
      borrowLeave: !!borrowLeave,
      borrowedDays: 0,
      leaveDeducted: false,
      currentLevel: 1,
      maxLevel: stages.length,
      overallStatus: 'PENDING', // PENDING, APPROVED, REJECTED, CANCELLED
      stages,
      logs: [
        {
          action: 'CREATED',
          actor: employeeName,
          role: 'EMPLOYEE',
          timestamp: new Date().toISOString(),
          note: 'Permohonan diajukan oleh karyawan.'
        }
      ]
    };

    return this.db.insert('requests', newRequest);
  }

  // Process approval or rejection by an approver
  processStep(requestId, { approverId, approverName, approverRole, decision, note = '' }) {
    const request = this.db.findById('requests', requestId);
    if (!request) {
      throw new Error('Pengajuan tidak ditemukan.');
    }

    if (request.overallStatus !== 'PENDING') {
      throw new Error(`Pengajuan ini sudah berstatus ${request.overallStatus}.`);
    }

    // Segregation of duties: nobody may approve or reject their own request,
    // even when their role matches the current stage.
    if (String(approverId) === String(request.employeeId)) {
      throw new Error('Anda tidak dapat memproses pengajuan Anda sendiri. Pengajuan harus diproses oleh atasan/approver lain.');
    }

    const currentStageIndex = request.stages.findIndex(s => s.level === request.currentLevel);
    if (currentStageIndex === -1) {
      throw new Error('Tahap approval tidak valid.');
    }

    const stage = request.stages[currentStageIndex];

    // Person-locked check: SUPERVISOR steps may only be processed by the
    // assigned supervisor (or a superadmin), not by any SPV-role employee.
    if (stage.personLocked) {
      if (approverRole !== 'SUPERADMIN' && String(approverId) !== String(stage.approverId)) {
        throw new Error(`Akses ditolak. Tahap ini hanya dapat diproses oleh ${stage.approverName || 'atasan langsung'} (atasan langsung pemohon), atau SUPERADMIN.`);
      }
    } else if (approverRole !== 'SUPERADMIN' && approverRole !== stage.roleRequired) {
      // Role check: approver must match stage role or be superadmin
      throw new Error(`Akses ditolak. Tahap ${stage.level} (${stage.roleTitle}) membutuhkan role ${stage.roleRequired}, role Anda adalah ${approverRole}.`);
    }

    const timestamp = new Date().toISOString();

    if (decision === 'REJECT') {
      stage.status = 'REJECTED';
      stage.actedBy = approverId;
      stage.actedByName = approverName;
      stage.actedAt = timestamp;
      stage.note = note || 'Ditolak tanpa catatan.';

      request.overallStatus = 'REJECTED';
      request.logs.push({
        action: 'REJECTED',
        level: stage.level,
        actor: approverName,
        role: approverRole,
        timestamp,
        note: stage.note
      });

      return this.db.update('requests', requestId, request);
    }

    if (decision === 'APPROVE') {
      stage.status = 'APPROVED';
      stage.actedBy = approverId;
      stage.actedByName = approverName;
      stage.actedAt = timestamp;
      stage.note = note || 'Disetujui.';

      request.logs.push({
        action: 'APPROVED_STAGE',
        level: stage.level,
        actor: approverName,
        role: approverRole,
        timestamp,
        note: stage.note
      });

      // Check if there are further stages
      if (request.currentLevel < request.maxLevel) {
        request.currentLevel += 1;
        const nextStage = request.stages[request.currentLevel - 1];
        nextStage.status = 'PENDING';
      } else {
        // Final stage reached & approved
        request.overallStatus = 'APPROVED';
        request.logs.push({
          action: 'FINAL_APPROVAL',
          actor: approverName,
          role: approverRole,
          timestamp,
          note: 'Seluruh tingkatan approval selesai disetujui.'
        });
      }

      return this.db.update('requests', requestId, request);
    }

    throw new Error('Keputusan tidak valid. Gunakan APPROVE atau REJECT.');
  }
}

module.exports = ApprovalEngine;
