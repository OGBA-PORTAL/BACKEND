import { Request, Response } from 'express';
import * as money from '../services/orgExam.service.js';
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

export const remove = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: await orgs.deleteOrganisation(req, String(req.params.id)) });
});

// ---- money ----
export const moneyOf = catchAsync(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    res.json({
        status: 'success',
        data: { summary: await money.orgMoney(id), ...(await money.orgStatement(id)) },
    });
});
export const payout = catchAsync(async (req: Request, res: Response) => {
    res.status(201).json({
        status: 'success',
        data: await money.recordPayout(req, String(req.params.id), req.body),
    });
});
export const earnings = catchAsync(async (_req: Request, res: Response) => {
    res.json({ status: 'success', data: await money.platformEarnings() });
});
