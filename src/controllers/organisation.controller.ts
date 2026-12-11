import { Request, Response } from 'express';
import * as orgs from '../services/organisation.service.js';
import { catchAsync } from '../utils/catchAsync.js';

export const list = catchAsync(async (_req: Request, res: Response) => {
    res.json({ status: 'success', data: { organisations: await orgs.listOrganisations() } });
});
export const create = catchAsync(async (req: Request, res: Response) => {
    res.status(201).json({ status: 'success', data: { organisation: await orgs.createOrganisation(req, req.body) } });
});
export const update = catchAsync(async (req: Request, res: Response) => {
    res.json({
        status: 'success',
        data: { organisation: await orgs.updateOrganisation(req, String(req.params.id), req.body) },
    });
});
export const addAdmin = catchAsync(async (req: Request, res: Response) => {
    res.status(201).json({
        status: 'success',
        data: await orgs.createOrgAdmin(req, String(req.params.id), req.body),
    });
});
