import { supabase } from '../../config/supabase.js';
import ApiError from '../../utils/ApiError.js';
import { HTTP_STATUS } from '../../utils/constants.js';
import { buildMonthsOrFilter } from '../../utils/monthFilter.js';

class BatchRepository {
    constructor() {
        this.table = 'batches'
    }

    async create(payload) {
    const { data, error } = await supabase.from(this.table).insert(payload).select().single();
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to create batch', [{ field: 'Batch', message: error.message }]);
    return data;
  }

  async update(id, payload) {
    const { data, error } = await supabase.from(this.table).update(payload).eq('id', id).select().single();
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to update carpenter', [{ field: 'id', message: error.message }]);
    return data;
  }

  async deleteBatch(id) {
    const { data, error } = await supabase.from(this.table).delete().eq('id', id).select().single();
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to delete Batch', [{ field: 'id', message: error.message }]);
    return data;
  }

  async findById(id) {
    const { data, error } = await supabase.from(this.table).select('*').eq('id', id).maybeSingle();
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to fetch carpenter', [{ field: 'id', message: error.message }]);
    return data;
  }

  // Strip characters that have meaning inside a PostgREST or() filter
  // (commas, parentheses, quotes, backslashes) and ilike wildcards.
  sanitizeSearch(search) {
    if (typeof search !== 'string') return '';
    return search.replace(/[,()"'\\%_*:]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // ids of mobilisers whose name matches the search term
  async findMobiliserIdsByName(term) {
    if (!term) return [];
    const { data, error } = await supabase
      .from('platform_users')
      .select('id')
      .ilike('name', `%${term}%`)
      .limit(200);
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to search mobilisers', [{ field: 'search', message: error.message }]);
    return (data ?? []).map((u) => u.id);
  }

  // Resolve the search term into a PostgREST or() expression (or null)
  async buildSearchFilter(search) {
    const term = this.sanitizeSearch(search);
    if (!term) return null;

    const like = `%${term}%`;
    const clauses = [
      `batch_id.ilike.${like}`,
      `trainer_name.ilike.${like}`,
      `trainer_phoneno.ilike.${like}`,
      `state.ilike.${like}`,
      `district.ilike.${like}`,
      `city_town.ilike.${like}`,
    ];

    const mobiliserIds = await this.findMobiliserIdsByName(term);
    if (mobiliserIds.length) clauses.push(`mobiliser_id.in.(${mobiliserIds.join(',')})`);

    return clauses.join(',');
  }

  // Shared filter logic for the list query and the stats query
  applyListFilters(query, filters = {}, { searchFilter, months = [] } = {}) {
    Object.entries(filters).forEach(([key, value]) => {
      if (value) query = query.eq(key, value);
    });

    if (searchFilter) query = query.or(searchFilter);

    // Month filter: batches whose workshop_date falls in ANY selected month
    const monthsFilter = buildMonthsOrFilter('workshop_date', months);
    if (monthsFilter) query = query.or(monthsFilter);

    return query;
  }

  async findAll(filters = {}, options = {}) {
    const { page = 1, pageSize = 50, searchFilter, sort, months = [] } = options;
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    // NOTE: many batches share the same workshop_date. Ordering by that column
    // alone is non-deterministic in Postgres, so rows could shift between pages
    // (some shown twice, others never). The `id` tie-breaker makes the order
    // stable so every batch lands on exactly one page.
   let query = supabase
      .from("batches_with_counts")
      .select(
        `
          *,
          mobiliser:platform_users!fk_batches_mobiliser(
            id,
            name,
            email,
            phone_no
          )
        `,
        { count: "exact" }
      );

    query = this.applyListFilters(query, filters, { searchFilter, months });

    if (sort) {
      const [column, direction] = sort.split(',');
      query = query.order(column, { ascending: direction !== 'desc' });
    }

    query = query
      .order("workshop_date", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    const { data, error, count } = await query;
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to fetch carpenters', [{ field: 'query', message: error.message }]);

    return { data, count: count ?? 0 };
  }

  // Totals across ALL batches matching the filters (not just the current page)
  async getStats(filters = {}, options = {}) {
    const { searchFilter, months = [] } = options;

    let query = supabase.from('batches_with_counts').select('status,total_participants');
    query = this.applyListFilters(query, filters, { searchFilter, months });

    const { data, error } = await query;
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to fetch batch stats', [{ field: 'query', message: error.message }]);

    const rows = data ?? [];
    const isHeld = (b) => String(b.status).toUpperCase() === 'COMPLETED';
    const sumParticipants = (list) => list.reduce((sum, b) => sum + (Number(b.total_participants) || 0), 0);
    const held = rows.filter(isHeld);

    return {
      totalBatches: rows.length,
      batchesHeld: held.length,
      totalParticipants: sumParticipants(rows),
      participantsInHeldBatches: sumParticipants(held),
    };
  }

  async findByAadhaar(aadhaarNumber) {
    const { data, error } = await supabase.from(this.table).select('*').eq('id_no', aadhaarNumber).maybeSingle();
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to fetch carpenter', [{ field: 'aadhaar_number', message: error.message }]);
    return data;
  }

  async findByMobile(mobileNumber) {
    const { data, error } = await supabase.from(this.table).select('*').eq('mobile_no', mobileNumber).maybeSingle();
    if (error) throw new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Unable to fetch carpenter', [{ field: 'mobile_number', message: error.message }]);
    return data;
  }
}


export default BatchRepository;