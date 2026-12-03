import { create } from 'zustand';
import axios from 'axios';

const API_BASE_URL = (import.meta.env.VITE_BASE_URL || 'http://127.0.0.1:4100').replace(/\/$/, '');
axios.defaults.baseURL = API_BASE_URL;

const normalizeApiResponse = (payload) => payload?.data ?? payload;
const getErrorMessage = (error) => error?.response?.data?.message || error?.response?.data?.errors?.[0]?.message || error?.response?.data?.error || 'Request failed';

// Helper to set headers
const setAuthHeader = (token) => {
  if (token) {
    axios.defaults.headers.common['Authorization'] = `Bearer ${token}`;
  } else {
    delete axios.defaults.headers.common['Authorization'];
  }
};

// Check local storage
const cachedToken = localStorage.getItem('vault_token');
const cachedUser = localStorage.getItem('vault_user') ? JSON.parse(localStorage.getItem('vault_user')) : {};
if (cachedToken) {
  setAuthHeader(cachedToken);
}

// Query params for GET /api/carpenters - shared by the paged table fetch and
// the "export all filtered records" fetch so both always apply the same filters.
const BATCHES_PAGE_SIZE = 50;

function buildRecordsQueryParams(activeFilters, page, pageSize) {
  const params = {
    page,
    pageSize,
    search: activeFilters.search,
    category: activeFilters.category,
    state: activeFilters.state,
    district: activeFilters.district,
    batch: activeFilters?.batch?.id,
    insuranceClaim: activeFilters.insuranceClaim || 'All',
    months: Array.isArray(activeFilters.months) ? activeFilters.months.join(',') : '',
  };
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== ''));
}

export const useVaultStore = create((set, get) => ({
  // Auth state
  token: cachedToken,
  user: cachedUser,
  isAuthenticated: !!cachedToken,
  authError: null,
  authLoading: false,
  // Records state
  records: [],
  recordsMobilizer:[],
  recordsLoading: false,
  batchTable:[],
  batchStats: { totalBatches: 0, batchesHeld: 0, totalParticipants: 0, participantsInHeldBatches: 0 },
  pagination: {
    total: 0,
    page: 1,
    limit: 200,
    totalPages: 1,
  },
  filters: {
    search: '',
    category: '',
    state: '',
    district: '',
    insuranceClaim: 'All',
    months: [],        // Records page: enrollment months (YYYY-MM)
    batchMonths: [],   // Batches page: workshop months (YYYY-MM)
    batchStatus: '',   // Batches page: PLANNED | ONGOING | COMPLETED | CANCELLED
    sortBy: 'srNo',
    sortOrder: 'asc'
  },
  aggregates: {
    categories: [],
    states: []
  },
  userMobilisers:[],
  userBase:[],
  userBaseLoading:false,
    // Import state
  selectedFile: null,
  previewRows: [],
  previewCount: 0,
  isParsing: false,
  isUploading: false,
  uploadResult: null,
  error: null,
  importHistory: [],
  activityLogs: [],
  allBatches:[],
  // Analytics state
  analyticsData: null,
  analyticsLoading: false,

  certificateLinksUpload: { loading: false, error: null, result: null },
  insuranceLinksUpload: { loading: false, error: null, result: null },

  // AUTH ACTIONS
  login: async (email, password) => {
    set({ authLoading: true, authError: null });
    try {
      const response = await axios.post('/api/auth/login', { email, password });
      const payload = normalizeApiResponse(response.data);
      const token = payload?.token;
      const user = payload?.user;

      if (!token) {
        throw new Error('No authentication token returned by the server.');
      }

      localStorage.setItem('vault_token', token);
      localStorage.setItem('vault_user', JSON.stringify(user || {}));
      setAuthHeader(token);
      set({ token, user: user || null, isAuthenticated: true, authLoading: false });
      return true;
    } catch (error) {
      const message = getErrorMessage(error);
      set({ authError: message, authLoading: false });
      return false;
    }
  },

  signup: async (name, email, phone_no, password, role) => {
    set({ authLoading: true, authError: null });
    try {
      await axios.post('/api/auth/register', { name, email, phone_no, password, role });
      // return get().login(email, password);

    } catch (error) {
      const message = getErrorMessage(error);
      set({ authError: message, authLoading: false });
      return false;
    }
  },

  logout: () => {
    localStorage.removeItem('vault_token');
    localStorage.removeItem('vault_user');
    setAuthHeader(null);  
    set({ token: null, user: null, isAuthenticated: false, uploadPreview: null });
    return true
  },

  blockUser: async(userId)=>{
    try {
      await axios.patch(`/api/auth/block-user/${userId}`);
      // get().fetchUsers();
    } catch (error) {
      console.error('Failed to Block users:', error);
    }
  },

  // RECORD ACTIONS
  recordsError: null,
  fetchRecords: async (page = 1, forceFilters = {}) => {
    set({ recordsLoading: true, recordsError: null });
    try {
      const activeFilters = { ...get().filters, ...forceFilters };
      const response = await axios.get('/api/carpenters', {
        params: buildRecordsQueryParams(activeFilters, page, 200)
      });

      console.log(response.data);

      const payload = normalizeApiResponse(response.data);
      const items = payload?.items ?? payload?.records ?? [];
      const paginationData = payload?.pagination ?? {};

      set({
        records: items,
        pagination: {
          total: paginationData.total ?? items.length,
          page: paginationData.page ?? page,
          limit: paginationData.pageSize ?? 200,
          totalPages: paginationData.totalPages ?? 1,
        },
        aggregates: payload?.aggregates ?? { categories: [], states: [] },
        recordsLoading: false,
        filters: activeFilters
      });
    } catch (error) {
      const status = error?.response?.status;
      const message = status === 429
        ? 'Too many requests to the server. Please wait a few minutes and try again.'
        : getErrorMessage(error);
      set({ recordsLoading: false, recordsError: message });
      console.error('Failed to load partnership vault entries:', error);
    }
  },


  /**
   * Fetches every record matching the current Records filters/search (all
   * pages, not just the one on screen) - used by the Excel export when no
   * rows are ticked. Doesn't touch `records`, so the table is unaffected.
   */
  fetchAllFilteredRecords: async () => {
    const PAGE_SIZE = 1000;
    const activeFilters = get().filters;
    const all = [];
    let page = 1;
    let totalPages = 1;

    do {
      const response = await axios.get('/api/carpenters', {
        params: buildRecordsQueryParams(activeFilters, page, PAGE_SIZE)
      });
      const payload = normalizeApiResponse(response.data);
      const items = payload?.items ?? payload?.records ?? [];
      all.push(...items);
      totalPages = payload?.pagination?.totalPages ?? 1;
      if (items.length === 0) break;
      page += 1;
    } while (page <= totalPages);

    return all;
  },

  fetchAllBatches: async (page = 1, forceFilters = {}) => {
    set({ recordsLoading: true });
    try {
      const activeFilters = { ...get().filters, ...forceFilters };
      const response = await axios.get('/api/batches');

      console.log(response.data.data.items);

     set({allBatches:response.data.data.items})
    } catch (error) {
      set({ recordsLoading: false });
      console.error('Failed to load partnership vault entries:', error);
    }
  },

  fetchBatches: async (page = 1, forceFilters = {}) => {
    set({ recordsLoading: true, recordsError: null });
    try {
      const activeFilters = { ...get().filters, ...forceFilters };
      const batchMonths = Array.isArray(activeFilters.batchMonths) ? activeFilters.batchMonths : [];
      const response = await axios.get('/api/batches', {
        params: {
          page,
          pageSize: BATCHES_PAGE_SIZE,
          search: activeFilters.search,
          category: activeFilters.category,
          state: activeFilters.state,
          district:activeFilters.district,
          status: activeFilters.batchStatus || undefined,
          months: batchMonths.length ? batchMonths.join(',') : undefined,
          // sort: activeFilters.sortBy ? `${activeFilters.sortBy},${activeFilters.sortOrder}` : undefined,
        }
      });

      console.log(response.data);

      const payload = normalizeApiResponse(response.data.data);
      const items = payload?.items ?? payload?.records ?? [];
      const paginationData = payload?.pagination ?? {};

      set({
        batchTable: items,
        batchStats: payload?.stats ?? get().batchStats,
        pagination: {
          total: paginationData.total ?? items.length,
          page: paginationData.page ?? page,
          limit: paginationData.pageSize ?? BATCHES_PAGE_SIZE,
          totalPages: paginationData.totalPages ?? 1,
        },
        aggregates: payload?.aggregates ?? { categories: [], states: [] },
        recordsLoading: false,
        filters: activeFilters
      });
    } catch (error) {
      const status = error?.response?.status;
      const message = status === 429
        ? 'Too many requests to the server. Please wait a few minutes and try again.'
        : getErrorMessage(error);
      set({ recordsLoading: false, recordsError: message });
      console.error('Failed to load batches:', error);
    }
  },

  fetchUsers: async ()=>{
    try {
      set({userBaseLoading:true})
      const response = await axios.get('/api/auth/allusers');
      const payload = normalizeApiResponse(response.data);
      set({ userBase: payload, userBaseLoading:false });

    } catch (error) {
      console.error('Failed to load users:', error);
      set({ userBase: [], userBaseLoading:false });
      
    }
  },
  setFilters: (newFilters) => {
    set({ filters: { ...get().filters, ...newFilters } });
  },

  addRecord: async (recordData) => {
    try {
      console.log(recordData instanceof FormData); // Should be true

      for (const [key, value] of recordData.entries()) {
        console.log(key, value);
      }
      const payload = recordData;
      
      // console.log(payload);
      
      const response = await axios.post('/api/carpenters', recordData);
      const normalized = normalizeApiResponse(response.data);
      set((state) => ({
        records: [normalized, ...state.records],
        pagination: { ...state.pagination, total: state.pagination.total + 1 }
      }));
      return normalized;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  updateRecord: async (id, updatedData) => {
    try {
      const response = await axios.put(`/api/carpenters/${id}`, updatedData);
      const normalized = normalizeApiResponse(response.data);
      set((state) => ({
        records: state.records.map(rec => rec.id === id ? normalized : rec)
      }));
      return normalized;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  deleteRecordParticipant: async(id)=>{
    try {
      await axios.delete(`/api/records/${id}`);
      return true;
    } catch (error) {
      console.error('Delete record failed:', error);
      return false;
    }
  },
  deleteBatch: async(id)=>{
    try {
      await axios.delete(`/api/batches/delete/${id}`);
      return true;
    } catch (error) {
      console.error('Delete batch failed:', error);
      return false;
    }
  },
  deleteRecord: async (id) => {
    try {
      await axios.delete(`/api/auth/delete/${id}`);
      return true;
    } catch (error) {
      console.error('Delete record failed:', error);
      return false;
    }
  },

  bulkDeleteRecords: async (ids) => {
    try {
      await axios.post('/api/carpenters/participants/bulk-delete', ids );
      get().fetchRecords(1);
      return true;
    } catch (error) {
      console.error('Bulk delete failed:', error);
      return false;
    }
  },

  deduplicateRecords: async () => {
    try {
      const response = await axios.post('/records/deduplicate');
      get().fetchRecords(1);
      return response.data;
    } catch (error) {
      console.error('Deduplication failed:', error);
      throw new Error(error.response?.data?.error || 'Deduplication failed.');
    }
  },

  uploadDocument: async (recordId, docType, file) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('docType', docType);
    try {
      const response = await axios.post(`/records/${recordId}/upload-document`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      // Refetch records to get updated document path
      get().fetchRecords(get().pagination.page);
      return response.data.path;
    } catch (error) {
      console.error('Document upload failed:', error);
      throw new Error(error.response?.data?.error || 'Document upload failed.');
    }
  },

  // UPLOAD & INGESTION ACTIONS
  uploadFilePreview: async (file) => {
    set({ uploadLoading: true, uploadError: null, uploadPreview: null });
    try {
      const formData = new FormData();
      formData.append('file', file);

      const response = await axios.post('/upload/preview', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      set({ uploadPreview: response.data, uploadLoading: false });
      return response.data;
    } catch (error) {
      const errorMsg = error.response?.data?.error || 'Spreadsheet ingestion failed.';
      set({ uploadError: errorMsg, uploadLoading: false });
      return null;
    }
  },

  importFileFinal: async (filePath, mapping, fileName) => {
    set({ uploadLoading: true });
    try {
      const response = await axios.post('/upload/import', { filePath, mapping, fileName });
      set({ uploadPreview: null, uploadLoading: false });
      get().fetchRecords(1);
      return response.data;
    } catch (error) {
      set({ uploadLoading: false });
      throw new Error(error.response?.data?.error || 'Final import mapping failed.');
    }
  },

  fetchImportHistory: async () => {
    try {
      const response = await axios.get('/imports');
      set({ importHistory: response.data });
    } catch (error) {
      console.error('Failed to load upload history logs:', error);
    }
  },

  // SYSTEM LOGS & ANALYTICS ACTIONS
  fetchAnalytics: async (period = 'monthly') => {
    set({ analyticsLoading: true });
    try {
      const response = await axios.get('/api/dashboard', { params: { period } });
      console.log('Analytics response from /api/dashboard:', response.data.data);
      set({ analyticsData: response.data.data, analyticsLoading: false });
    } catch (error) {
      set({ analyticsLoading: false });
      console.error('Failed to fetch analytics statistics:', error);
    }
  },

  resolveStorageFileUrl: async (filePath) => {
    if (!filePath) return null;

    if (typeof filePath === 'string' && /^https?:\/\//i.test(filePath)) {
      return filePath;
    }

    try {
      const response = await axios.get('/api/storage/signed-url', {
        params: { path: filePath }
      });
      const payload = normalizeApiResponse(response.data);
      return payload?.signedUrl || payload?.data?.signedUrl || null;
    } catch (error) {
      console.error('Failed to resolve storage file URL:', error);
      return null;
    }
  },

  addToBatch: async (payload) => {
    try {
      const response = await axios.put('/api/carpenters/addtobatch/batches', payload);
      return true;
    } catch (error) {
      console.error('Failed to fetch analytics statistics:', error);
    }
  },

  fetchMobilisers: async ()=>{
    try {
      const response = await axios.get('/api/auth/fetch-mobilisers');
      set({ userMobilisers: response.data.data});

    }catch(error){
      console.error("Failed to fetch userData by role.")
    }
  },

  createBatch: async (payload)=>{
    try{
      const batch = payload
      await axios.post('/api/batches/create', batch)
      return true
    }catch(error){
      throw new Error(getErrorMessage(error));
    }
  },
  updateBatch: async (payload)=>{
    try{
      const status = payload.status
      await axios.put(`/api/batches/edit/${payload.id}`, {status: status})
      return true
    }catch(error){
      throw new Error(getErrorMessage(error));
    }
  },
  updateCompletedBatch: async(payload, id)=>{
    try {
      const config = payload instanceof FormData ? {
        headers: { 'Content-Type': 'multipart/form-data' }
      } : undefined;
      await axios.put(`/api/batches/complete-batch/${id}`, payload, config);
      return true;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  

  fetchActivityLogs: async () => {
    try {
      const response = await axios.get('/activity-logs');
      set({ activityLogs: response.data });
    } catch (error) {
      console.error('Failed to fetch admin security trails:', error);
    }
  },

  setSelectedFile: async (file) => {
    set({ selectedFile: file, error: null, uploadResult: null, isParsing: true, previewRows: [], previewCount: 0 });
 
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
 
      set({
        previewRows: rows.slice(0, 5),
        previewCount: rows.length,
        isParsing: false,
      });
    } catch (err) {
      set({
        error: "That file couldn't be read. Confirm it's a valid .xlsx or .xls file and try again.",
        isParsing: false,
      });
    }
  },
 
  clearSelectedFile: () => set({ 
    selectedFile: null,
    previewRows: [],
    previewCount: 0,
    isParsing: false,
    isUploading: false,
    uploadResult: null,
    error: null
  }),
 
  /**
   * Sends the original file to the backend for parsing, validation, and
   * insertion into the participants table.
   */
  // uploa
  //   const { selectedFile } = get();
  //   if (!selectedFile) return null;
 
  //   set({ isUploading: true, error: null });
 
  //   try {
  //     const formData = new FormData();
  //     formData.append('file', selectedFile);
 
  //     const response = await axios.post(`/api/file/upload`, formData);
  //     console.log(response);
  //     const result = await response.data.message;
 
  //     if (!result) {
  //       throw new Error(result.message || 'Upload failed.');
  //     }
 
  //     set({ uploadResult: result, isUploading: false });
  //     return result;
  //   } catch (err) {
  //     set({ error: err.message, isUploading: false });
  //     throw err;
  //   }
  // },
 
  uploadFile: async () => {
  const { selectedFile } = get();
  if (!selectedFile) return;

  set({ isUploading: true, error: null, uploadResult: null });
  try {
    const formData = new FormData();
    formData.append('file', selectedFile);
    const { data } = await axios.post('/api/file/upload', formData);
    set({ uploadResult: data });
  } catch (err) {
    const body = err.response?.data;
    if (body && typeof body === 'object' && 'totalRows' in body) {
      // Server processed the file but rejected rows (duplicates, validation, etc.)
      set({ uploadResult: body });
    } else {
      // Network failure, 401/413/500, etc. - nothing row-level to show
      set({ error: body?.message || err.message || 'Upload failed. Please try again.' });
    }
  } finally {
    set({ isUploading: false });
  }
},
  reset: () => set({ ...initialState }),

  uploadCertificateLinks: async (file) => {
    set({ certificateLinksUpload: { loading: true, error: null, result: null } });
    try {
      const formData = new FormData();
      formData.append('file', file);
      const response = await axios.post('/api/links/certificates/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const result = normalizeApiResponse(response.data);
      set({ certificateLinksUpload: { loading: false, error: null, result } });
      return result;
    } catch (error) {
      const message = getErrorMessage(error);
      set({ certificateLinksUpload: { loading: false, error: message, result: null } });
      throw new Error(message);
    }
  },

  uploadInsuranceLinks: async (file) => {
    set({ insuranceLinksUpload: { loading: true, error: null, result: null } });
    try {
      const formData = new FormData();
      formData.append('file', file);
      const response = await axios.post('/api/links/insurance/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const result = normalizeApiResponse(response.data);
      set({ insuranceLinksUpload: { loading: false, error: null, result } });
      return result;
    } catch (error) {
      const message = getErrorMessage(error);
      set({ insuranceLinksUpload: { loading: false, error: message, result: null } });
      throw new Error(message);
    }
  },

  
   fetchMobilizerRecords: async (page = 1, forceFilters = {}) => {
    set({ recordsLoading: true });
    try {
      const activeFilters = { ...get().filters, ...forceFilters };
      const response = await axios.get('/api/carpenters/fetch/mobilizer-records', {
        params: {
          page,
          pageSize: activeFilters.limit || 20,
          search: activeFilters.search,
          category: activeFilters.category,
          state: activeFilters.state,
          district:activeFilters.district
          // sort: activeFilters.sortBy ? `${activeFilters.sortBy},${activeFilters.sortOrder}` : undefined,
        }
      });

      console.log(response.data);

      const payload = normalizeApiResponse(response.data);
      const items = payload?.items ?? payload?.records ?? [];
      const paginationData = payload?.pagination ?? {};

      set({
        recordsMobilizer: items,
        pagination: {
          total: paginationData.total ?? items.length,
          page: paginationData.page ?? page,
          limit: paginationData.pageSize ?? activeFilters.limit ?? 20,
          totalPages: paginationData.totalPages ?? 1,
        },
        aggregates: payload?.aggregates ?? { categories: [], states: [] },
        recordsLoading: false,
        filters: activeFilters
      });
    } catch (error) {
      set({ recordsLoading: false });
      console.error('Failed to load partnership vault entries:', error);
    }
  }

}));
