import React, { useState, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import PrivateLayout from '../../layouts/PrivateLayout';
import StatCard from '../../components/common/StatCard';
import Badge from '../../components/common/Badge';
import DiamondTimelineModal from '../../components/timeline/DiamondTimelineModal';
import ConfirmModal from '../../components/common/ConfirmModal';
import { useDiamonds } from '../../context/DiamondContext';
import {
  ArrowLeft,
  HardHat,
  Gem,
  CheckCircle2,
  Clock,
  Activity,
  Eye,
  Trash2,
  Search,
  Calendar,
  PackageCheck,
  Inbox,
  Building2,
  ListOrdered,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react';

const COMPLETED_STATUSES = ['COMPLETED', 'VERIFIED', 'DEPOSITED', 'RETURNED'];
const IN_PROGRESS_STATUSES = ['IN PROGRESS', 'WORK COMPLETED'];
const PENDING_STATUSES = ['ASSIGNED', 'REWORK'];

const normalizeDateStr = (val) => {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  return '';
};

const getTodayIso = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const getRoughWeight = (d) => parseFloat(d?.weight) || 0;
const getActualOrRoughWeight = (d) => parseFloat(d?.actualWeight || d?.weight) || 0;
const getAssignedDate = (d) => normalizeDateStr(d?.assignedDate || d?.receivedDate);
const getDepositDate = (d) => {
  if (!d || d.status === 'WORKER RETURN' || d.status === 'REWORK') return '';
  if (d.depositedDate) return normalizeDateStr(d.depositedDate);
  if (COMPLETED_STATUSES.includes(d.status)) {
    return normalizeDateStr(d.verifiedDate || d.completedDate);
  }
  return '';
};

const WorkerDetails = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { workers, diamonds, deleteWorker } = useDiamonds();

  const [selectedDiamond, setSelectedDiamond] = useState(null);
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Pagination & Filtering state
  const [activeSection, setActiveSection] = useState('summary'); // 'summary' | 'history'
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [dateActivityMode, setDateActivityMode] = useState('all'); // 'all' | 'received' | 'deposited'

  const worker = workers.find((w) => w.id === id);
  const workerId = worker?.id;

  const workerDiamonds = useMemo(() => {
    if (!workerId) return [];
    return diamonds.filter((d) => d.assignedWorkerId === workerId);
  }, [diamonds, workerId]);

  // Apply From/To date range and search/status for overall KPI & Date-Wise table
  const rangeFilteredWorkable = useMemo(() => {
    return workerDiamonds.filter((d) => {
      if (d.status === 'WORKER RETURN') return false;
      const aDate = getAssignedDate(d);
      const depDate = getDepositDate(d);
      if (fromDate) {
        const inRange = (aDate && aDate >= fromDate) || (depDate && depDate >= fromDate);
        if (!inRange) return false;
      }
      if (toDate) {
        const inRange = (aDate && aDate <= toDate) || (depDate && depDate <= toDate);
        if (!inRange) return false;
      }
      return true;
    });
  }, [workerDiamonds, fromDate, toDate]);

  const totalAssignedList = rangeFilteredWorkable;
  const totalAssigned = totalAssignedList.length;
  const totalAssignedWeight = totalAssignedList.reduce((sum, d) => sum + getRoughWeight(d), 0);

  const inProgressList = totalAssignedList.filter((d) => IN_PROGRESS_STATUSES.includes(d.status));
  const inProgress = inProgressList.length;
  const inProgressWeight = inProgressList.reduce((sum, d) => sum + getRoughWeight(d), 0);

  const completedList = totalAssignedList.filter((d) => COMPLETED_STATUSES.includes(d.status));
  const completed = completedList.length;
  const completedWeight = completedList.reduce((sum, d) => sum + getRoughWeight(d), 0);
  const completedPolishedWeight = completedList.reduce((sum, d) => sum + getActualOrRoughWeight(d), 0);

  const pendingList = totalAssignedList.filter((d) => PENDING_STATUSES.includes(d.status));
  const pending = pendingList.length;
  const pendingWeight = pendingList.reduce((sum, d) => sum + getRoughWeight(d), 0);

  // Selected Date Daily Breakdown (Received on date vs Deposited on date + Completed/Pending — all summed by Original Weight)
  const selectedDateStats = useMemo(() => {
    if (!selectedDate) return null;
    const workable = workerDiamonds.filter((d) => d.status !== 'WORKER RETURN');

    const receivedOnDate = workable.filter((d) => getAssignedDate(d) === selectedDate);
    const depositedOnDate = workable.filter((d) => getDepositDate(d) === selectedDate);

    const completedFromDateBatch = receivedOnDate.filter((d) => COMPLETED_STATUSES.includes(d.status));
    const inProgressFromDateBatch = receivedOnDate.filter((d) => IN_PROGRESS_STATUSES.includes(d.status));
    const pendingFromDateBatch = receivedOnDate.filter((d) => PENDING_STATUSES.includes(d.status));

    return {
      date: selectedDate,
      receivedCount: receivedOnDate.length,
      receivedWeight: receivedOnDate.reduce((s, d) => s + getRoughWeight(d), 0),
      depositedCount: depositedOnDate.length,
      depositedWeight: depositedOnDate.reduce((s, d) => s + getRoughWeight(d), 0),
      depositedPolishedWeight: depositedOnDate.reduce((s, d) => s + getActualOrRoughWeight(d), 0),
      completedCount: completedFromDateBatch.length,
      completedWeight: completedFromDateBatch.reduce((s, d) => s + getRoughWeight(d), 0),
      inProgressCount: inProgressFromDateBatch.length,
      inProgressWeight: inProgressFromDateBatch.reduce((s, d) => s + getRoughWeight(d), 0),
      pendingCount: pendingFromDateBatch.length,
      pendingWeight: pendingFromDateBatch.reduce((s, d) => s + getRoughWeight(d), 0)
    };
  }, [workerDiamonds, selectedDate]);

  // Date-Wise Summary Table (grouped across all Assigned & Deposit dates — Original Weight totals)
  const dateWiseSummary = useMemo(() => {
    const map = {};
    const ensureRow = (dateKey) => {
      if (!map[dateKey]) {
        map[dateKey] = {
          date: dateKey,
          received: 0,
          receivedWeight: 0,
          deposited: 0,
          depositedWeight: 0,
          completed: 0,
          completedWeight: 0,
          inProgress: 0,
          inProgressWeight: 0,
          pending: 0,
          pendingWeight: 0
        };
      }
      return map[dateKey];
    };

    workerDiamonds.forEach((d) => {
      if (d.status === 'WORKER RETURN') return;
      const aDate = getAssignedDate(d);
      const depDate = getDepositDate(d);
      const roughW = getRoughWeight(d);

      if (aDate) {
        const matchesFrom = !fromDate || aDate >= fromDate;
        const matchesTo = !toDate || aDate <= toDate;
        if (matchesFrom && matchesTo) {
          const row = ensureRow(aDate);
          row.received += 1;
          row.receivedWeight += roughW;
          if (COMPLETED_STATUSES.includes(d.status)) {
            row.completed += 1;
            row.completedWeight += roughW;
          } else if (IN_PROGRESS_STATUSES.includes(d.status)) {
            row.inProgress += 1;
            row.inProgressWeight += roughW;
          } else {
            row.pending += 1;
            row.pendingWeight += roughW;
          }
        }
      }

      if (depDate) {
        const matchesFrom = !fromDate || depDate >= fromDate;
        const matchesTo = !toDate || depDate <= toDate;
        if (matchesFrom && matchesTo) {
          const depRow = ensureRow(depDate);
          depRow.deposited += 1;
          depRow.depositedWeight += roughW;
        }
      }
    });

    return Object.values(map).sort((a, b) => new Date(b.date) - new Date(a.date));
  }, [workerDiamonds, fromDate, toDate]);

  const dateWiseTotals = useMemo(() => {
    return dateWiseSummary.reduce(
      (acc, r) => ({
        received: acc.received + r.received,
        receivedWeight: acc.receivedWeight + r.receivedWeight,
        deposited: acc.deposited + r.deposited,
        depositedWeight: acc.depositedWeight + r.depositedWeight,
        completed: acc.completed + r.completed,
        completedWeight: acc.completedWeight + r.completedWeight,
        inProgress: acc.inProgress + r.inProgress,
        inProgressWeight: acc.inProgressWeight + r.inProgressWeight,
        pending: acc.pending + r.pending,
        pendingWeight: acc.pendingWeight + r.pendingWeight
      }),
      {
        received: 0,
        receivedWeight: 0,
        deposited: 0,
        depositedWeight: 0,
        completed: 0,
        completedWeight: 0,
        inProgress: 0,
        inProgressWeight: 0,
        pending: 0,
        pendingWeight: 0
      }
    );
  }, [dateWiseSummary]);

  // Company-wise breakdown for this worker (shows how many diamonds & weight per company)
  const companySummaryList = useMemo(() => {
    const map = {};
    workerDiamonds.forEach((d) => {
      if (d.status === 'WORKER RETURN') return;
      const cKey = String(d.companyId || d.companyCode || d.companyName || 'unknown');
      if (!map[cKey]) {
        map[cKey] = {
          key: cKey,
          companyId: d.companyId || '',
          name: d.companyName || 'Unknown Company',
          code: d.companyCode || '',
          total: 0,
          completed: 0,
          inProgress: 0,
          pending: 0,
          weight: 0
        };
      }
      const row = map[cKey];
      row.total += 1;
      row.weight += getRoughWeight(d);
      if (COMPLETED_STATUSES.includes(d.status)) {
        row.completed += 1;
      } else if (IN_PROGRESS_STATUSES.includes(d.status)) {
        row.inProgress += 1;
      } else {
        row.pending += 1;
      }
    });
    return Object.values(map).sort((a, b) => b.total - a.total);
  }, [workerDiamonds]);

  // Filter diamonds based on selected date, date range, company, search and status
  const filteredDiamonds = useMemo(() => {
    return workerDiamonds.filter((d) => {
      const aDate = getAssignedDate(d);
      const depDate = getDepositDate(d);

      if (selectedDate) {
        if (dateActivityMode === 'received') {
          if (aDate !== selectedDate) return false;
        } else if (dateActivityMode === 'deposited') {
          if (depDate !== selectedDate) return false;
        } else {
          if (aDate !== selectedDate && depDate !== selectedDate) return false;
        }
      } else {
        if (fromDate && (!aDate || aDate < fromDate) && (!depDate || depDate < fromDate)) return false;
        if (toDate && (!aDate || aDate > toDate) && (!depDate || depDate > toDate)) return false;
      }

      if (companyFilter) {
        const cKey = String(d.companyId || d.companyCode || d.companyName || 'unknown');
        if (cKey !== companyFilter) return false;
      }

      if (statusFilter && d.status !== statusFilter) return false;
      if (searchTerm) {
        const q = searchTerm.toLowerCase().trim();
        const matchBarcode = String(d.barcode || '').toLowerCase().includes(q);
        const matchComp = String(d.companyName || '').toLowerCase().includes(q);
        const matchCode = String(d.companyCode || '').toLowerCase().includes(q);
        const matchShape = String(d.shape || d.size || '').toLowerCase().includes(q);
        if (!matchBarcode && !matchComp && !matchCode && !matchShape) return false;
      }
      return true;
    });
  }, [workerDiamonds, selectedDate, dateActivityMode, fromDate, toDate, companyFilter, searchTerm, statusFilter]);

  const filteredSummary = useMemo(() => {
    return filteredDiamonds.reduce(
      (acc, d) => {
        if (d.status === 'WORKER RETURN') return acc;
        acc.total += 1;
        acc.weight += getRoughWeight(d);
        if (COMPLETED_STATUSES.includes(d.status)) {
          acc.completed += 1;
        } else if (IN_PROGRESS_STATUSES.includes(d.status)) {
          acc.inProgress += 1;
        } else {
          acc.pending += 1;
        }
        return acc;
      },
      { total: 0, completed: 0, inProgress: 0, pending: 0, weight: 0 }
    );
  }, [filteredDiamonds]);

  // Calculate pagination boundaries
  const totalCount = filteredDiamonds.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const startIndex = (safeCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const paginatedDiamonds = filteredDiamonds.slice(startIndex, endIndex);

  if (!worker) {
    return (
      <PrivateLayout title="Worker Not Found">
        <div className="text-center py-5">
          <h5>Worker record not found.</h5>
          <button className="btn btn-navy mt-3" onClick={() => navigate('/workers')}>
            Back to Workers Roster
          </button>
        </div>
      </PrivateLayout>
    );
  }

  const handleOpenTimeline = (diamond) => {
    setSelectedDiamond(diamond);
    setIsTimelineOpen(true);
  };

  const confirmDeleteWorker = async () => {
    setIsDeleting(true);
    try {
      await deleteWorker(worker.id);
      setShowDeleteModal(false);
      navigate('/workers');
    } catch (err) {
      console.error('Failed to delete worker', err);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <PrivateLayout title={`Artisan Profile - ${worker.name}`}>
      {/* Header Info */}
      <div className="card card-custom p-4 mb-4 shadow-sm">
        <div className="d-flex flex-column flex-sm-row justify-content-between align-items-sm-center gap-3">
          <div className="d-flex align-items-center">
            <button className="btn btn-light border rounded-circle p-2 me-3" onClick={() => navigate('/workers')}>
              <ArrowLeft size={18} />
            </button>
            <div className="avatar bg-navy text-warning rounded-circle me-3 fw-bold fs-4 d-flex align-items-center justify-content-center" style={{ width: '48px', height: '48px', backgroundColor: '#0A192F' }}>
              <HardHat size={24} />
            </div>
            <div>
              <div className="d-flex align-items-center gap-2">
                <h4 className="font-heading fw-bold text-navy mb-0" style={{ color: '#0A192F' }}>
                  {worker.name}
                </h4>
                <span className="badge bg-light text-navy border font-mono">{worker.employeeId}</span>
                <span className="badge bg-success-subtle text-success border border-success-subtle ms-1">{worker.status}</span>
              </div>
              <p className="text-muted small mb-0 mt-1">
                Department: <strong>{worker.department}</strong> | Phone: {worker.phone}
              </p>
            </div>
          </div>
          <button
            className="btn btn-outline-danger rounded-pill px-3 py-1.5 font-heading fw-semibold text-nowrap d-inline-flex align-items-center align-self-start align-self-sm-center"
            onClick={() => setShowDeleteModal(true)}
            title="Delete Worker"
          >
            <Trash2 size={15} className="me-1.5" /> Delete Artisan
          </button>
        </div>
      </div>

      {/* Stats KPI */}
      <div className="row g-3 mb-4">
        <div className="col-6 col-md-3">
          <StatCard
            title="Total Assigned"
            value={totalAssigned}
            unit="pcs"
            weight={totalAssignedWeight}
            weightLabel="Assigned Wt"
            icon={Gem}
            colorType="total"
            subtitle={fromDate || toDate ? 'Selected range' : 'All-time assigned'}
          />
        </div>
        <div className="col-6 col-md-3">
          <StatCard
            title="In Progress"
            value={inProgress}
            unit="pcs"
            weight={inProgressWeight}
            weightLabel="Active Wt"
            icon={Activity}
            colorType="production"
            subtitle="Active on bench"
          />
        </div>
        <div className="col-6 col-md-3">
          <StatCard
            title="Completed"
            value={completed}
            unit="pcs"
            weight={completedWeight}
            weightLabel="Original Wt"
            icon={CheckCircle2}
            colorType="completed"
            subtitle={`Polished: ${completedPolishedWeight.toFixed(3)} ct`}
          />
        </div>
        <div className="col-6 col-md-3">
          <StatCard
            title="Pending Deposit"
            value={pending}
            unit="pcs"
            weight={pendingWeight}
            weightLabel="Pending Wt"
            icon={Clock}
            colorType="pending"
            subtitle="Awaiting deposit / rework"
          />
        </div>
      </div>

      {/* Two-Section Module Switcher */}
      <div className="card card-custom p-2.5 p-md-3 mb-4 shadow-sm">
        <div className="d-flex flex-column flex-md-row align-items-stretch align-items-md-center justify-content-between gap-2">
          <div className="d-flex flex-wrap p-1 rounded-3 border w-100 w-md-auto" style={{ backgroundColor: '#F1F5F9', gap: '4px' }}>
            <button
              type="button"
              className={`btn btn-sm px-3.5 py-2 fw-semibold d-inline-flex align-items-center justify-content-center flex-grow-1 flex-md-grow-0 transition-all ${
                activeSection === 'summary'
                  ? 'btn-navy text-white shadow-sm'
                  : 'text-secondary border-0 bg-transparent'
              }`}
              style={{
                borderRadius: '6px',
                border: activeSection === 'summary' ? '1px solid #D4AF37' : '1px solid transparent'
              }}
              onClick={() => setActiveSection('summary')}
            >
              <Calendar size={16} className={activeSection === 'summary' ? 'text-warning me-1.5' : 'text-muted me-1.5'} />
              <span>Date-Wise Worker Production &amp; Weight Summary</span>
              <span
                className="badge rounded-pill ms-2 px-2 py-0.5 font-monospace"
                style={{
                  backgroundColor: activeSection === 'summary' ? '#D4AF37' : '#E2E8F0',
                  color: activeSection === 'summary' ? '#0A192F' : '#475569',
                  fontSize: '0.72rem',
                  fontWeight: 700
                }}
              >
                {dateWiseSummary.length}
              </span>
            </button>

            <button
              type="button"
              className={`btn btn-sm px-3.5 py-2 fw-semibold d-inline-flex align-items-center justify-content-center flex-grow-1 flex-md-grow-0 transition-all ${
                activeSection === 'history'
                  ? 'btn-navy text-white shadow-sm'
                  : 'text-secondary border-0 bg-transparent'
              }`}
              style={{
                borderRadius: '6px',
                border: activeSection === 'history' ? '1px solid #D4AF37' : '1px solid transparent'
              }}
              onClick={() => setActiveSection('history')}
            >
              <ListOrdered size={16} className={activeSection === 'history' ? 'text-warning me-1.5' : 'text-muted me-1.5'} />
              <span>Diamond Work Assignment History</span>
              <span
                className="badge rounded-pill ms-2 px-2 py-0.5 font-monospace"
                style={{
                  backgroundColor: activeSection === 'history' ? '#D4AF37' : '#E2E8F0',
                  color: activeSection === 'history' ? '#0A192F' : '#475569',
                  fontSize: '0.72rem',
                  fontWeight: 700
                }}
              >
                {workerDiamonds.length}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* SECTION 1: DATE-WISE WORKER PRODUCTION & WEIGHT SUMMARY */}
      {activeSection === 'summary' && (
        <>
          {/* Date Filter & Selected Date Activity Section */}
          <div className="card card-custom p-3 p-md-4 mb-4 shadow-sm">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <h6 className="font-heading fw-bold text-navy mb-0 d-flex align-items-center" style={{ color: '#0A192F' }}>
            <Calendar size={18} className="me-2 text-warning" /> Date-Wise Filter & Selected Date Activity
          </h6>
          <div className="d-flex align-items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-outline-primary rounded-pill px-3 py-1 fw-semibold"
              style={{ fontSize: '0.78rem' }}
              onClick={() => {
                setSelectedDate(getTodayIso());
                setFromDate('');
                setToDate('');
                setDateActivityMode('all');
                setCurrentPage(1);
              }}
            >
              Today
            </button>
            {(selectedDate || fromDate || toDate) && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary rounded-pill px-3 py-1"
                style={{ fontSize: '0.78rem' }}
                onClick={() => {
                  setSelectedDate('');
                  setFromDate('');
                  setToDate('');
                  setDateActivityMode('all');
                  setCurrentPage(1);
                }}
              >
                Clear Dates
              </button>
            )}
          </div>
        </div>

        <div className="row g-3 align-items-end">
          <div className="col-12 col-sm-6 col-lg-4">
            <label className="form-label fw-semibold small text-muted mb-1">
              Selected Date (Receive &amp; Deposit Check)
            </label>
            <input
              type="date"
              className="form-control"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                setFromDate('');
                setToDate('');
                setDateActivityMode('all');
                setCurrentPage(1);
              }}
            />
          </div>
          <div className="col-12 col-sm-6 col-lg-4">
            <label className="form-label fw-semibold small text-muted mb-1">From Date (Range)</label>
            <input
              type="date"
              className="form-control"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setSelectedDate('');
                setCurrentPage(1);
              }}
            />
          </div>
          <div className="col-12 col-sm-6 col-lg-4">
            <label className="form-label fw-semibold small text-muted mb-1">To Date (Range)</label>
            <input
              type="date"
              className="form-control"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setSelectedDate('');
                setCurrentPage(1);
              }}
            />
          </div>
        </div>

        {/* Selected Date Daily Snapshot */}
        {selectedDateStats && (
          <div className="mt-4 pt-3 border-top">
            <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
              <div className="d-flex align-items-center gap-2">
                <span className="badge font-mono fw-bold px-2.5 py-1.5" style={{ backgroundColor: '#0A192F', color: '#D4AF37' }}>
                  {selectedDateStats.date}
                </span>
                <span className="fw-bold text-navy small" style={{ color: '#0A192F' }}>
                  Daily Worker Snapshot
                </span>
              </div>
              <div className="d-flex flex-wrap align-items-center gap-2">
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${dateActivityMode === 'all' ? 'btn-navy text-white' : 'btn-outline-secondary'}`}
                    onClick={() => { setDateActivityMode('all'); setCurrentPage(1); }}
                  >
                    All Activity
                  </button>
                  <button
                    type="button"
                    className={`btn ${dateActivityMode === 'received' ? 'btn-navy text-white' : 'btn-outline-secondary'}`}
                    onClick={() => { setDateActivityMode('received'); setCurrentPage(1); }}
                  >
                    Received ({selectedDateStats.receivedCount})
                  </button>
                  <button
                    type="button"
                    className={`btn ${dateActivityMode === 'deposited' ? 'btn-navy text-white' : 'btn-outline-secondary'}`}
                    onClick={() => { setDateActivityMode('deposited'); setCurrentPage(1); }}
                  >
                    Deposited ({selectedDateStats.depositedCount})
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary rounded-pill px-2.5 py-1 fw-semibold"
                  style={{ fontSize: '0.76rem' }}
                  onClick={() => {
                    setCurrentPage(1);
                    setActiveSection('history');
                  }}
                >
                  View Stones in History →
                </button>
              </div>
            </div>

            <div className="row g-2.5">
              <div className="col-6 col-lg-3">
                <div className="p-3 rounded-3 border bg-light h-100">
                  <div className="d-flex align-items-center justify-content-between mb-1">
                    <span className="text-uppercase fw-bold text-muted" style={{ fontSize: '0.68rem' }}>Received on Date</span>
                    <Inbox size={15} className="text-primary" />
                  </div>
                  <div className="fs-4 fw-bold font-heading" style={{ color: '#0A192F' }}>
                    {selectedDateStats.receivedCount} <span className="fs-6 fw-normal text-muted">pcs</span>
                  </div>
                  <div className="small font-mono fw-bold text-primary">
                    {selectedDateStats.receivedWeight.toFixed(3)} ct <span className="fw-normal text-muted">(Rough)</span>
                  </div>
                </div>
              </div>

              <div className="col-6 col-lg-3">
                <div className="p-3 rounded-3 border h-100" style={{ backgroundColor: '#EEF2FF', borderColor: '#C7D2FE' }}>
                  <div className="d-flex align-items-center justify-content-between mb-1">
                    <span className="text-uppercase fw-bold" style={{ fontSize: '0.68rem', color: '#4338CA' }}>Deposited on Date</span>
                    <PackageCheck size={15} style={{ color: '#4338CA' }} />
                  </div>
                  <div className="fs-4 fw-bold font-heading" style={{ color: '#312E81' }}>
                    {selectedDateStats.depositedCount} <span className="fs-6 fw-normal" style={{ color: '#4338CA' }}>pcs</span>
                  </div>
                  <div className="small font-mono fw-bold" style={{ color: '#4338CA' }}>
                    {selectedDateStats.depositedWeight.toFixed(3)} ct <span className="fw-normal">(Orig Wt • Polished: {selectedDateStats.depositedPolishedWeight.toFixed(3)} ct)</span>
                  </div>
                </div>
              </div>

              <div className="col-6 col-lg-3">
                <div className="p-3 rounded-3 border h-100" style={{ backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }}>
                  <div className="d-flex align-items-center justify-content-between mb-1">
                    <span className="text-uppercase fw-bold" style={{ fontSize: '0.68rem', color: '#15803D' }}>Completed (Date Batch)</span>
                    <CheckCircle2 size={15} style={{ color: '#15803D' }} />
                  </div>
                  <div className="fs-4 fw-bold font-heading" style={{ color: '#14532D' }}>
                    {selectedDateStats.completedCount} <span className="fs-6 fw-normal" style={{ color: '#15803D' }}>pcs</span>
                  </div>
                  <div className="small font-mono fw-bold" style={{ color: '#15803D' }}>
                    {selectedDateStats.completedWeight.toFixed(3)} ct
                  </div>
                </div>
              </div>

              <div className="col-6 col-lg-3">
                <div className="p-3 rounded-3 border h-100" style={{ backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }}>
                  <div className="d-flex align-items-center justify-content-between mb-1">
                    <span className="text-uppercase fw-bold" style={{ fontSize: '0.68rem', color: '#B45309' }}>Pending (Date Batch)</span>
                    <Clock size={15} style={{ color: '#B45309' }} />
                  </div>
                  <div className="fs-4 fw-bold font-heading" style={{ color: '#78350F' }}>
                    {selectedDateStats.pendingCount + selectedDateStats.inProgressCount}{' '}
                    <span className="fs-6 fw-normal" style={{ color: '#B45309' }}>pcs</span>
                  </div>
                  <div className="small font-mono fw-bold" style={{ color: '#B45309' }}>
                    {(selectedDateStats.pendingWeight + selectedDateStats.inProgressWeight).toFixed(3)} ct{' '}
                    {selectedDateStats.inProgressCount > 0 && (
                      <span className="fw-normal">({selectedDateStats.inProgressCount} in prog.)</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Date-Wise Worker Production Summary Table */}
      <div className="card card-custom p-3 p-md-4 mb-4 shadow-sm">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <h6 className="font-heading fw-bold text-navy mb-0 d-flex align-items-center" style={{ color: '#0A192F' }}>
            <Calendar size={18} className="me-2 text-warning" /> Date-Wise Worker Production &amp; Weight Summary
          </h6>
          <small className="text-muted">Click any date row to inspect receive &amp; deposit activity</small>
        </div>

        <div className="table-responsive">
          <table className="table table-custom table-sticky-first table-hover text-center align-middle mb-0">
            <thead>
              <tr>
                <th className="text-start text-nowrap">DATE</th>
                <th className="text-nowrap text-center">RECEIVED (ASSIGNED)</th>
                <th className="text-nowrap text-center">DEPOSITED (ON DATE)</th>
                <th className="text-nowrap text-center">COMPLETED</th>
                <th className="text-nowrap text-center">IN PROGRESS</th>
                <th className="text-nowrap text-center">PENDING</th>
              </tr>
            </thead>
            <tbody>
              {dateWiseSummary.length === 0 ? (
                <tr>
                  <td colSpan="6" className="text-muted py-4">
                    No date-wise production records found for this worker.
                  </td>
                </tr>
              ) : (
                dateWiseSummary.map((row) => {
                  const isSelectedRow = selectedDate === row.date;
                  return (
                    <tr
                      key={row.date}
                      onClick={() => {
                        setSelectedDate(isSelectedRow ? '' : row.date);
                        setDateActivityMode('all');
                        setCurrentPage(1);
                      }}
                      style={{
                        cursor: 'pointer',
                        backgroundColor: isSelectedRow ? '#EFF6FF' : undefined
                      }}
                    >
                      <td className="text-start fw-bold text-nowrap font-mono" style={{ color: '#0A192F' }}>
                        {row.date}
                        {isSelectedRow && (
                          <span className="badge bg-primary ms-2" style={{ fontSize: '0.65rem' }}>Selected</span>
                        )}
                      </td>
                      <td className="text-center">
                        <span className="badge font-mono fw-bold px-2.5 py-1" style={{ backgroundColor: '#F1F5F9', color: '#0A192F', border: '1px solid #CBD5E1' }}>
                          {row.received} pcs
                        </span>
                        <div className="small font-mono fw-semibold text-dark mt-1">
                          {row.receivedWeight.toFixed(3)} ct
                        </div>
                      </td>
                      <td className="text-center">
                        <span className="badge px-2.5 py-1 fw-bold font-mono" style={{ backgroundColor: '#EEF2FF', color: '#4338CA', border: '1px solid #C7D2FE' }}>
                          {row.deposited} pcs
                        </span>
                        <div className="small font-mono fw-semibold mt-1" style={{ color: '#4338CA' }}>
                          {row.depositedWeight.toFixed(3)} ct
                        </div>
                      </td>
                      <td className="text-center">
                        <span className="badge px-2.5 py-1 fw-bold font-mono" style={{ backgroundColor: '#DCFCE7', color: '#15803D', border: '1px solid #86EFAC' }}>
                          {row.completed} pcs
                        </span>
                        <div className="small font-mono fw-semibold mt-1" style={{ color: '#15803D' }}>
                          {row.completedWeight.toFixed(3)} ct
                        </div>
                      </td>
                      <td className="text-center">
                        <span className="badge px-2.5 py-1 fw-bold font-mono" style={{ backgroundColor: '#FEF3C7', color: '#B45309', border: '1px solid #FCD34D' }}>
                          {row.inProgress} pcs
                        </span>
                        <div className="small font-mono fw-semibold mt-1" style={{ color: '#B45309' }}>
                          {row.inProgressWeight.toFixed(3)} ct
                        </div>
                      </td>
                      <td className="text-center">
                        <span className="badge px-2.5 py-1 fw-bold font-mono" style={{ backgroundColor: '#F1F5F9', color: '#475569', border: '1px solid #CBD5E1' }}>
                          {row.pending} pcs
                        </span>
                        <div className="small font-mono fw-semibold text-muted mt-1">
                          {row.pendingWeight.toFixed(3)} ct
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {dateWiseSummary.length > 0 && (
              <tfoot className="table-light fw-bold">
                <tr>
                  <td className="text-start text-navy font-heading" style={{ color: '#0A192F' }}>TOTAL</td>
                  <td className="text-center font-mono">
                    <div>{dateWiseTotals.received} pcs</div>
                    <small className="text-dark">{dateWiseTotals.receivedWeight.toFixed(3)} ct</small>
                  </td>
                  <td className="text-center font-mono" style={{ color: '#4338CA' }}>
                    <div>{dateWiseTotals.deposited} pcs</div>
                    <small>{dateWiseTotals.depositedWeight.toFixed(3)} ct</small>
                  </td>
                  <td className="text-center font-mono" style={{ color: '#15803D' }}>
                    <div>{dateWiseTotals.completed} pcs</div>
                    <small>{dateWiseTotals.completedWeight.toFixed(3)} ct</small>
                  </td>
                  <td className="text-center font-mono" style={{ color: '#B45309' }}>
                    <div>{dateWiseTotals.inProgress} pcs</div>
                    <small>{dateWiseTotals.inProgressWeight.toFixed(3)} ct</small>
                  </td>
                  <td className="text-center font-mono text-muted">
                    <div>{dateWiseTotals.pending} pcs</div>
                    <small>{dateWiseTotals.pendingWeight.toFixed(3)} ct</small>
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
        </>
      )}

      {/* SECTION 2: DIAMOND WORK ASSIGNMENT HISTORY + COMPANY-WISE FILTER */}
      {activeSection === 'history' && (
      <div className="card card-custom p-4 shadow-sm">
        <div className="d-flex flex-column flex-md-row justify-content-between align-items-md-center gap-3 mb-3">
          <div className="d-flex flex-wrap align-items-center gap-2">
            <h6 className="font-heading fw-bold text-navy mb-0 d-flex align-items-center" style={{ color: '#0A192F' }}>
              <Gem size={18} className="me-2 text-warning" /> Diamond Work Assignment History
            </h6>
            <span className="badge font-mono fw-bold px-2.5 py-1" style={{ backgroundColor: '#F1F5F9', color: '#0A192F', border: '1px solid #CBD5E1' }}>
              {filteredDiamonds.length} / {workerDiamonds.length} Stones
            </span>
            {(selectedDate || fromDate || toDate) && (
              <span className="badge rounded-pill px-2.5 py-1 d-inline-flex align-items-center gap-1" style={{ backgroundColor: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE' }}>
                <span>
                  Date: {selectedDate || `${fromDate || '...'} to ${toDate || '...'}`}
                </span>
                <button
                  type="button"
                  className="btn btn-link p-0 border-0 text-primary fw-bold text-decoration-none ms-1"
                  style={{ fontSize: '0.78rem', lineHeight: 1 }}
                  onClick={() => {
                    setSelectedDate('');
                    setFromDate('');
                    setToDate('');
                    setDateActivityMode('all');
                    setCurrentPage(1);
                  }}
                  title="Clear Date Filter"
                >
                  ×
                </button>
              </span>
            )}
          </div>

          {/* Quick Search, Company Filter & Status Filter */}
          <div className="d-flex flex-wrap align-items-center gap-2">
            <div className="position-relative" style={{ minWidth: '175px' }}>
              <Search size={14} className="position-absolute top-50 start-0 translate-middle-y ms-2.5 text-muted" />
              <input
                type="text"
                className="form-control form-control-sm ps-4 pe-2"
                placeholder="Search barcode or shape..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setCurrentPage(1);
                }}
              />
            </div>

            <select
              className="form-select form-select-sm fw-semibold"
              style={{ width: 'auto', minWidth: '175px', fontSize: '0.825rem' }}
              value={companyFilter}
              onChange={(e) => {
                setCompanyFilter(e.target.value);
                setCurrentPage(1);
              }}
            >
              <option value="">All Companies ({companySummaryList.length})</option>
              {companySummaryList.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}{c.code ? ` (${c.code})` : ''} — {c.total} pcs
                </option>
              ))}
            </select>

            <select
              className="form-select form-select-sm fw-medium"
              style={{ width: 'auto', minWidth: '130px', fontSize: '0.825rem' }}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setCurrentPage(1);
              }}
            >
              <option value="">All Statuses</option>
              <option value="ASSIGNED">ASSIGNED</option>
              <option value="IN PROGRESS">IN PROGRESS</option>
              <option value="WORK COMPLETED">WORK COMPLETED</option>
              <option value="DEPOSITED">DEPOSITED</option>
              <option value="VERIFIED">VERIFIED</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="RETURNED">RETURNED (Submitted to Co.)</option>
              <option value="WORKER RETURN">WORKER RETURN (Unable to Work)</option>
              <option value="REWORK">REWORK</option>
            </select>

            {(searchTerm || statusFilter || companyFilter) && (
              <button
                className="btn btn-sm btn-outline-secondary rounded-pill px-2.5 py-1"
                style={{ fontSize: '0.78rem' }}
                onClick={() => {
                  setSearchTerm('');
                  setStatusFilter('');
                  setCompanyFilter('');
                  setCurrentPage(1);
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Company-Wise Breakdown Pills & Filtered Work Summary */}
        {companySummaryList.length > 0 && (
          <div className="p-3 mb-3 rounded-3 border bg-light">
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
              <span className="small fw-bold text-navy d-flex align-items-center" style={{ color: '#0A192F' }}>
                <Building2 size={14} className="me-1.5 text-warning" /> Company-Wise Diamond Work Breakdown
              </span>
              <div className="d-flex flex-wrap align-items-center gap-2 small font-mono">
                <span className="badge bg-white text-dark border px-2 py-1">
                  Total: {filteredSummary.total} pcs ({filteredSummary.weight.toFixed(3)} ct)
                </span>
                <span className="badge px-2 py-1" style={{ backgroundColor: '#DCFCE7', color: '#15803D', border: '1px solid #86EFAC' }}>
                  Completed: {filteredSummary.completed}
                </span>
                <span className="badge px-2 py-1" style={{ backgroundColor: '#FEF3C7', color: '#B45309', border: '1px solid #FCD34D' }}>
                  Pending / Active: {filteredSummary.pending + filteredSummary.inProgress}
                </span>
              </div>
            </div>

            <div className="d-flex flex-wrap gap-2">
              <button
                type="button"
                className={`btn btn-sm rounded-pill px-3 py-1 fw-semibold ${
                  !companyFilter ? 'btn-navy text-white shadow-xs' : 'btn-white bg-white border text-dark'
                }`}
                style={{
                  fontSize: '0.78rem',
                  borderColor: !companyFilter ? '#D4AF37' : undefined
                }}
                onClick={() => {
                  setCompanyFilter('');
                  setCurrentPage(1);
                }}
              >
                All Companies ({companySummaryList.reduce((sum, c) => sum + c.total, 0)})
              </button>

              {companySummaryList.map((c) => {
                const isSelected = companyFilter === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    className={`btn btn-sm rounded-pill px-3 py-1 fw-semibold d-inline-flex align-items-center gap-1.5 ${
                      isSelected ? 'btn-navy text-white shadow-xs' : 'btn-white bg-white border text-dark'
                    }`}
                    style={{
                      fontSize: '0.78rem',
                      borderColor: isSelected ? '#D4AF37' : undefined
                    }}
                    onClick={() => {
                      setCompanyFilter(isSelected ? '' : c.key);
                      setCurrentPage(1);
                    }}
                    title={`Completed: ${c.completed} | Pending: ${c.pending + c.inProgress} | Weight: ${c.weight.toFixed(3)} ct`}
                  >
                    <span>{c.name}</span>
                    {c.code && (
                      <span
                        className="badge font-mono px-1.5 py-0"
                        style={{
                          backgroundColor: isSelected ? 'rgba(255,255,255,0.18)' : '#F1F5F9',
                          color: isSelected ? '#FDE68A' : '#475569',
                          fontSize: '0.68rem'
                        }}
                      >
                        {c.code}
                      </span>
                    )}
                    <span
                      className="badge rounded-pill font-mono px-2 py-0.5"
                      style={{
                        backgroundColor: isSelected ? '#D4AF37' : '#EFF6FF',
                        color: isSelected ? '#0A192F' : '#1D4ED8',
                        fontSize: '0.7rem'
                      }}
                    >
                      {c.total} pcs • {c.weight.toFixed(2)} ct
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="table-responsive">
          <table className="table table-custom table-hover align-middle mb-0">
            <thead>
              <tr>
                <th style={{ width: '45px' }}>#</th>
                <th>Barcode</th>
                <th>Company</th>
                <th>Shape</th>
                <th className="text-nowrap">Rough Wt</th>
                <th className="text-nowrap">Actual Wt</th>
                <th className="text-nowrap">Assigned Date</th>
                <th className="text-nowrap">Deposited Date</th>
                <th className="text-nowrap">Completed Date</th>
                <th className="text-nowrap">Status</th>
                <th className="text-end text-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody>
              {workerDiamonds.length === 0 ? (
                <tr>
                  <td colSpan="11" className="text-center py-4 text-muted">
                    No diamond assignments recorded for this worker.
                  </td>
                </tr>
              ) : filteredDiamonds.length === 0 ? (
                <tr>
                  <td colSpan="11" className="text-center py-4 text-muted">
                    No diamonds found matching your search criteria.
                  </td>
                </tr>
              ) : (
                paginatedDiamonds.map((d, idx) => (
                  <tr key={d.id}>
                    <td className="text-muted small font-mono fw-semibold">
                      {startIndex + idx + 1}
                    </td>
                    <td>
                      <span className="font-heading fw-bold text-navy">{d.barcode}</span>
                    </td>
                    <td>
                      <span className="fw-semibold text-dark">{d.companyName}</span>
                      <span className="badge bg-light text-navy border ms-2">{d.companyCode}</span>
                    </td>
                    <td className="small">{d.shape || d.size || '-'}</td>
                    <td className="fw-semibold font-mono text-nowrap">{d.weight} ct</td>
                    <td className="small font-mono text-success fw-semibold text-nowrap">
                      {d.actualWeight ? `${d.actualWeight} ct` : '—'}
                    </td>
                    <td className="small text-muted text-nowrap">{getAssignedDate(d) || '-'}</td>
                    <td className="small text-muted text-nowrap">{getDepositDate(d) || '-'}</td>
                    <td className="small text-muted text-nowrap">{d.completedDate || d.verifiedDate || '-'}</td>
                    <td className="text-nowrap">
                      <Badge status={d.status} />
                    </td>
                    <td className="text-end text-nowrap">
                      <button
                        className="btn btn-compact-sm btn-outline-primary rounded-pill text-nowrap d-inline-flex align-items-center"
                        onClick={() => handleOpenTimeline(d)}
                        title="View Timeline"
                      >
                        <Eye size={13} className="me-1" /> History
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalCount > 0 && (
          <div className="d-flex flex-column flex-md-row justify-content-between align-items-center gap-3 pt-3 mt-3 border-top">
            {/* Left: Summary and Page Size Selector */}
            <div className="d-flex align-items-center flex-wrap gap-2 text-muted small">
              <span>
                Showing Sr No <strong className="text-dark font-mono">{startIndex + 1}</strong> to{' '}
                <strong className="text-dark font-mono">{endIndex}</strong> of{' '}
                <strong className="text-navy font-mono" style={{ color: '#0A192F' }}>{totalCount}</strong> assignments
              </span>
              <span className="text-muted d-none d-sm-inline">•</span>
              <div className="d-inline-flex align-items-center gap-1.5">
                <label htmlFor="workerPageSizeSelect" className="text-muted small mb-0 text-nowrap">Show per page:</label>
                <select
                  id="workerPageSizeSelect"
                  className="form-select form-select-sm py-1 px-2 fw-semibold border shadow-none"
                  style={{ width: 'auto', minWidth: '70px', fontSize: '0.8rem' }}
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>
            </div>

            {/* Right: Page Navigation Buttons */}
            <div className="d-flex align-items-center gap-1">
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary rounded-pill px-2 py-1 d-flex align-items-center justify-content-center shadow-none"
                style={{ width: '32px', height: '32px' }}
                onClick={() => setCurrentPage(1)}
                disabled={safeCurrentPage === 1}
                title="First Page"
              >
                <ChevronsLeft size={16} />
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary rounded-pill px-2 py-1 d-flex align-items-center justify-content-center shadow-none"
                style={{ width: '32px', height: '32px' }}
                onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                disabled={safeCurrentPage === 1}
                title="Previous Page"
              >
                <ChevronLeft size={16} />
              </button>

              {/* Numbered Page Buttons */}
              <div className="d-flex align-items-center gap-1 mx-1">
                {(() => {
                  const pages = [];
                  const maxButtons = 5;
                  let start = Math.max(1, safeCurrentPage - 2);
                  let end = Math.min(totalPages, start + maxButtons - 1);
                  if (end - start + 1 < maxButtons) {
                    start = Math.max(1, end - maxButtons + 1);
                  }
                  for (let p = start; p <= end; p++) {
                    pages.push(p);
                  }
                  return pages.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={`btn btn-sm rounded-pill fw-bold font-mono px-2.5 py-1 ${p === safeCurrentPage
                          ? 'btn-navy text-white shadow-xs'
                          : 'btn-outline-secondary border-0 text-dark'
                        }`}
                      style={{
                        minWidth: '32px',
                        height: '32px',
                        backgroundColor: p === safeCurrentPage ? '#0A192F' : 'transparent',
                        borderColor: p === safeCurrentPage ? '#0A192F' : 'transparent',
                        fontSize: '0.825rem'
                      }}
                      onClick={() => setCurrentPage(p)}
                    >
                      {p}
                    </button>
                  ));
                })()}
              </div>

              <button
                type="button"
                className="btn btn-sm btn-outline-secondary rounded-pill px-2 py-1 d-flex align-items-center justify-content-center shadow-none"
                style={{ width: '32px', height: '32px' }}
                onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
                disabled={safeCurrentPage === totalPages}
                title="Next Page"
              >
                <ChevronRight size={16} />
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary rounded-pill px-2 py-1 d-flex align-items-center justify-content-center shadow-none"
                style={{ width: '32px', height: '32px' }}
                onClick={() => setCurrentPage(totalPages)}
                disabled={safeCurrentPage === totalPages}
                title="Last Page"
              >
                <ChevronsRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      <DiamondTimelineModal
        isOpen={isTimelineOpen}
        onClose={() => setIsTimelineOpen(false)}
        diamond={selectedDiamond}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={showDeleteModal}
        onClose={() => !isDeleting && setShowDeleteModal(false)}
        onConfirm={confirmDeleteWorker}
        isLoading={isDeleting}
        title="Delete Artisan Worker"
        message={`Are you sure you want to permanently delete artisan "${worker.name}" (${worker.employeeId || 'ID Pending'})?${totalAssigned > 0
            ? ` WARNING: This artisan has ${totalAssigned} diamond records in their assignment history.`
            : ''
          } This action cannot be undone.`}
        confirmText="Delete Worker"
        cancelText="Keep Worker"
        confirmVariant="danger"
        icon="delete"
      />
    </PrivateLayout>
  );
};

export default WorkerDetails;
